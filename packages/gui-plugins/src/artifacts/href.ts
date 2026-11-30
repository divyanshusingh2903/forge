const ARTIFACT_VIEW_PATH = /^\/api\/experimental\/artifacts\/([^/?#]+)(?:\/versions\/([1-9]\d*))?\/view(?:\/|$)/

export type ParsedArtifactViewHref = {
  readonly id: string
  readonly version?: number
}

/**
 * Parses an artifact view link into its artifact ID and optional version. Accepts server-relative view paths and
 * absolute URLs on the session's server.
 */
export function parseArtifactViewHref(href: string, serverUrl?: string): ParsedArtifactViewHref | undefined {
  const trimmed = href.trim()

  if (!trimmed) return undefined
  const pathname = extractPathname(trimmed, serverUrl)

  if (!pathname) return undefined
  const match = ARTIFACT_VIEW_PATH.exec(pathname)

  if (!match) return undefined
  const id = decodeSegment(match[1])

  if (!id || !id.startsWith("art_")) return undefined

  if (!match[2]) return { id }
  const version = Number(match[2])

  return Number.isSafeInteger(version) ? { id, version } : undefined
}

function extractPathname(href: string, serverUrl?: string) {
  if (href.startsWith("/") && !href.startsWith("//")) return href.split(/[?#]/, 1)[0]

  if (!serverUrl || !/^https?:/i.test(href) || !URL.canParse(href) || !URL.canParse(serverUrl)) return undefined
  const target = new URL(href)
  const server = new URL(serverUrl)

  return target.origin === server.origin ? target.pathname : undefined
}

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment)
  } catch {
    return undefined
  }
}
