const registry = [];
export function registerCatalog(p) { registry.push(p); }
export function active() { return registry.length > 0; }
