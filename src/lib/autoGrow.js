export function autoGrow(node, _value) {
  function resize() {
    node.style.height = 'auto';
    node.style.height = Math.max(30, node.scrollHeight) + 'px';
  }
  node.addEventListener('input', resize);
  requestAnimationFrame(resize);
  return {
    update() {
      requestAnimationFrame(resize);
    },
    destroy() {
      node.removeEventListener('input', resize);
    }
  };
}
