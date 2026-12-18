export type Content =
  | {
      kind: "text"
      text: string
    }
  | {
      kind: "image"
      data: string
      paths?: string[]
    }
  | {
      kind: "files"
      paths: string[]
    }

export type Snapshot = (Content | { kind: "empty" | "unchanged" }) & {
  revision: string
  origin?: string
}
export type Publication = Content & {
  expectedRevision?: string
  origin?: string
}
export type Published = {
  revision: string
  skipped?: boolean
}

export interface Clipboard {
  read(since?: string): Promise<Snapshot>
  write(content: Publication): Promise<Published>
  close(): void
}

export type Entry = {
  path: string
  kind: "file" | "directory"
  size: number
}
export type Offer = {
  type: "offer"
  id: string
  kind: Content["kind"]
  entries: Entry[]
}
export type Transfer =
  | Offer
  | {
      type: "chunk"
      id: string
      index: number
      offset: number
      data: string
    }
  | {
      type: "file-end"
      id: string
      index: number
      sha256: string
    }
  | {
      type: "commit" | "abort"
      id: string
    }
export type Message =
  | Transfer
  | {
      type: "received"
      id: string
      accepted: boolean
    }
