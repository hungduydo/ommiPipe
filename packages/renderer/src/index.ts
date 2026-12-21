/**
 * The renderer (nuoikenh#49 slice A, nuoikenh#99): the `render.video` job on the Canvas engine
 * (`packages/engine`, ADR-020). `render.still` and the post templates follow in nuoikenh#100.
 */
export {
  libraryPinSchema,
  parseRenderVideoInput,
  RenderJobError,
  renderVideoInputSchema,
  renderVideoOutputSchema,
  sceneSchema,
  SHORT_SPEC,
  timedStorySchema,
  VIDEO_TEMPLATES,
  type LibraryPin,
  type RenderVideoInput,
  type RenderVideoOutput,
  type Scene,
  type TimedStory,
  type VideoTemplate,
} from './contract.js';
export { bundleEngine, bundleIdentity, bundleTemplates, engineDir, templatesDir } from './bundle.js';
export {
  lookSchema,
  parseRenderStillInput,
  POST_IMAGE_SPEC,
  renderStillInputSchema,
  renderStillOutputSchema,
  type LookInput,
  type RenderStillInput,
  type RenderStillOutput,
} from './contract.js';
export { R2Store, r2ConfigFromEnv, type R2Config } from './r2.js';
export { imageKey, postImageProblems, remotionStillRenderer, renderStillJob, toPostJpeg, type RenderStillDeps, type StillRenderer } from './still.js';
export { quoteCardV1Data, TEMPLATES, templateVersion, type QuoteCardV1Data, type TemplateVersion } from './templates.js';
export { canonicalJson, engineIdentity, sceneHash, SCENE_RENDER_SETTINGS } from './hash.js';
export { assertLibraryHas, libraryRefs } from './library.js';
export { isFaststart, probe, topLevelBoxes, videoStream, type Probe } from './probe.js';
export { AUDIO_ENCODE, frameAt, muxArgs, pieceArgs, pieceFrames, pieceKey, stitchPlan, stitchShort, VIDEO_ENCODE, type Piece, type StitchDeps } from './stitch.js';
export { storyFromSceneDir } from './story.js';
export { FileStore, videoKey, type ObjectStore } from './store.js';
export { remotionSceneRenderer, renderVideo, type RenderVideoDeps, type SceneRenderer } from './video.js';
