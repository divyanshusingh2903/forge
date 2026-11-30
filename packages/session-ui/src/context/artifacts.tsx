import { createContext, useContext, type ParentProps } from "solid-js"

export type ArtifactStatus = "available" | "deleted" | "unavailable" | "unknown"

const context = createContext<{
  readonly status: (artifactID: string) => ArtifactStatus
  readonly open: ((artifactID: string, version?: number) => void) | undefined
}>()

/**
 * Connects transcript artifact cards to the Artifacts panel. Without this provider, cards render without an Open action
 * unless an explicit `onOpen` prop is passed.
 */
export function ArtifactsProvider(
  props: ParentProps<{
    status: (artifactID: string) => ArtifactStatus
    onOpen?: (artifactID: string, version?: number) => void
  }>,
) {
  return (
    <context.Provider
      value={{
        status: (artifactID) => props.status(artifactID),
        get open() {
          return props.onOpen
        },
      }}
    >
      {props.children}
    </context.Provider>
  )
}

export const useArtifacts = () => useContext(context)
