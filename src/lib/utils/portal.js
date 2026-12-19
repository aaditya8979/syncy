/**
 * Moves a DOM node directly to document.body while Svelte keeps reactive bindings intact,
 * preventing overflow/transform clipping inside scrolled lists or windowed containers.
 */
export function portal(node) {
  if (typeof document === 'undefined') return {};
  document.body.appendChild(node);
  return {
    destroy() {
      if (node.parentNode) node.parentNode.removeChild(node);
    },
  };
}

