const DEFAULT_AUDIO_EXTS = ['.flac', '.alac', '.wav', '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.wma', '.wv', '.ape'];

export async function discoverImportFolder(selected, existingInputs, {
  readDir,
  videoExts,
  audioExts = DEFAULT_AUDIO_EXTS,
  inferMetadata,
  inferFolder,
  parseLooseTvFilename,
  parseAudioFolderName = null,
  probePath = null,
  mergeSourceWithResolution = null
}) {
  const entries = await readDir(selected);
  const items = [];
  const looseTvGroups = new Map();
  const inputs = { ...existingInputs };

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const isVideo = !entry.isDirectory && videoExts.some(ext => entry.name.toLowerCase().endsWith(ext));
    if (!entry.isDirectory && !isVideo) continue;

    if (!entry.isDirectory) {
      const parsedTv = parseLooseTvFilename(entry.name, '');
      if (parsedTv) {
        if (!looseTvGroups.has(parsedTv.normKey)) {
          looseTvGroups.set(parsedTv.normKey, {
            parsedTv,
            files: []
          });
        }
        looseTvGroups.get(parsedTv.normKey).files.push({
          name: entry.name,
          sourcePath: `${selected}/${entry.name}`
        });
        continue;
      }
    }

    let subTvFiles = [];
    let subParsedTv = null;
    let subAudioFiles = [];
    let subParsedAudio = null;
    if (entry.isDirectory) {
      const subEntries = await readDir(`${selected}/${entry.name}`).catch(() => []);
      const subVideos = subEntries.filter(se =>
        !se.isDirectory &&
        !se.name.startsWith('.') &&
        videoExts.some(ext => se.name.toLowerCase().endsWith(ext))
      );
      const directAudios = subEntries.filter(se =>
        !se.isDirectory &&
        !se.name.startsWith('.') &&
        audioExts.some(ext => se.name.toLowerCase().endsWith(ext))
      );
      const discDirs = subEntries.filter(se => se.isDirectory && /^(?:disc|cd|disk)\s*\d+/i.test(se.name.trim()));
      const discAudios = [];
      for (const dd of discDirs) {
        const dEntries = await readDir(`${selected}/${entry.name}/${dd.name}`).catch(() => []);
        for (const df of dEntries) {
          if (!df.isDirectory && !df.name.startsWith('.') && audioExts.some(ext => df.name.toLowerCase().endsWith(ext))) {
            discAudios.push({ name: `${dd.name}/${df.name}`, sourcePath: `${selected}/${entry.name}/${dd.name}/${df.name}` });
          }
        }
      }
      if (subVideos.length === 0 && (directAudios.length > 0 || discAudios.length > 0)) {
        subAudioFiles = [
          ...directAudios.map(f => ({ name: f.name, sourcePath: `${selected}/${entry.name}/${f.name}` })),
          ...discAudios
        ].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
        subParsedAudio = parseAudioFolderName
          ? parseAudioFolderName(entry.name, subAudioFiles.map(f => f.name))
          : { title: entry.name, year: '', director: '', quality: '', mbid: '', media_type: 'audio' };
      }
      const parsedSubs = subVideos
        .map(file => ({ file, tv: parseLooseTvFilename(file.name, entry.name) }))
        .filter(item => item.tv);
      if (parsedSubs.length > 0 && parsedSubs.length === subVideos.length) {
        subTvFiles = subVideos.map(file => ({
          name: file.name,
          sourcePath: `${selected}/${entry.name}/${file.name}`
        }));
        subParsedTv = parsedSubs.at(0).tv;
      }
    }

    const key = `import:${entry.name}`;
    items.push({
      key,
      name: entry.name,
      isDirectory: entry.isDirectory,
      sourcePath: `${selected}/${entry.name}`,
      ...(subTvFiles.length > 0 ? { files: subTvFiles } : subAudioFiles.length > 0 ? { files: subAudioFiles } : {})
    });
    if (!Reflect.get(inputs, key)) {
      Reflect.set(
        inputs,
        key,
        subParsedAudio
          ? {
              title: subParsedAudio.title,
              year: subParsedAudio.year,
              edition_year: subParsedAudio.edition_year || '',
              edition: subParsedAudio.edition || '',
              trackCount: subParsedAudio.trackCount || subAudioFiles.length || 0,
              director: subParsedAudio.director || '',
              quality: subParsedAudio.quality || '',
              mbid: subParsedAudio.mbid || '',
              media_type: 'audio',
              watch_status: ''
            }
          : subParsedTv
          ? {
              title: subParsedTv.title,
              year: subParsedTv.year,
              director: '',
              quality: '',
              media_type: 'tv',
              season_number: subParsedTv.season_number,
              watch_status: ''
            }
          : await (async () => {
              const base = entry.isDirectory ? await inferFolder(`${selected}/${entry.name}`, entry.name) : inferMetadata(entry.name);
              if (!probePath) return base;
              const p = await probePath(`${selected}/${entry.name}`).catch(() => null);
              if (!p?.quality && !p?.sizeText) return base;
              const q = p.quality ? (mergeSourceWithResolution ? mergeSourceWithResolution(base.quality, p.quality) : p.quality) : base.quality;
              return { ...base, quality: q, probedSizeText: p.sizeText || '' };
            })()
      );
    }
  }

  for (const [normKey, group] of looseTvGroups.entries()) {
    const { parsedTv, files } = group;
    const season = String(parsedTv.season_number).padStart(2, '0');
    const label = `${parsedTv.title} - s${season} (${files.length} ${files.length === 1 ? 'episode' : 'episodes'})`;
    const key = `import:tv:${normKey}`;
    items.push({
      key,
      name: label,
      isDirectory: false,
      sourcePath: files.at(0).sourcePath,
      files
    });
    if (!Reflect.get(inputs, key)) {
      Reflect.set(inputs, key, {
        title: parsedTv.title,
        year: parsedTv.year,
        director: '',
        quality: '',
        media_type: 'tv',
        season_number: parsedTv.season_number,
        watch_status: ''
      });
    }
  }

  items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { items, inputs };
}
