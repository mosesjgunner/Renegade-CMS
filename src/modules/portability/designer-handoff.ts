/** Deployment-owned, read-only designer handoff public operation.
 * The app routes must not import internal conversion implementation paths. */
export { previewFigmaFile, type FigmaHandoffPreview } from './designer-handoff/figma-preview'
export {
  applyReviewedDesign,
  DesignApplyConflict,
  type DesignConflictChoice,
  type DesignConflict,
} from './designer-handoff/figma-apply'
export { conversionPublicationBlockers } from './conversion-review-state'
