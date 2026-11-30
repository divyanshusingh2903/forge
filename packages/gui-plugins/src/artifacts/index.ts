import { Plugin, Store } from "@opencode/plugin/gui"
import { ArtifactCommentsStore } from "./comment"
import en from "./i18n/en"

export default Plugin.define({
  stores: {
    // Open and resolved comments for artifacts in this session, pinned to the version each comment was made on.
    comments: Store.session(ArtifactCommentsStore, { items: [] }),
  },
  i18n: { en },
})
