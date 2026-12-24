// The UI's view models (@ddd-qc/lit-happ, webcomponents/src) read these browser globals when they load.
import { customElements, HTMLElement } from '@lit-labs/ssr-dom-shim';

const g = globalThis as any;
g.window ??= g;
g.HTMLElement ??= HTMLElement;
g.customElements ??= customElements;
