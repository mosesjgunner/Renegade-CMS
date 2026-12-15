// Server entry point for the opt-in v2 media-edits route.
export {
  addSavedSoundtrack,
  appendSavedCfrVideo,
  appendSavedProxySourceWindow,
  appendSavedLongProxyWindow,
  createVideoProject,
  convertStillRecipeProject,
  moveSavedVideoClip,
  editSavedVideoCaption,
  editSavedPictureInPicture,
  editSavedVideoPointMarker,
  reopenVideoProject,
  restoreVideoProjectCheckpoint,
  saveVideoProject,
  splitSavedVideoClip,
  editSavedCfrVideoClip,
} from './video-project/video-project-store'
export { preflightPictureInPicture } from './video-project/picture-in-picture-preflight'
export { queueSavedEditProxy, readSavedEditProxy } from './video-project/edit-proxy-request'
