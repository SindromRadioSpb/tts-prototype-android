export function createUpload() {
  const panel = document.createElement('div');
  return { panel: () => panel, buttons: () => [], choose() {}, elsewhere() {}, stop() {}, resume() {} };
}
