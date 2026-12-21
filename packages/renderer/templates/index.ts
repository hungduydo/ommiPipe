import {registerRoot} from 'remotion';
import {TemplatesRoot} from './Root';

// The post templates' Remotion entry (design #37 §2: packages/renderer/templates/<code_id>). The renderer
// bundles it once, with the engine's public/ (the vendored fonts), and renders each still with renderStill.
registerRoot(TemplatesRoot);
