declare module 'sax' {
  type Attribute = { local: string; uri: string; value: string }
  type Tag = { local: string; uri: string; attributes: Record<string, Attribute> }
  type Parser = {
    onerror: (error: Error) => void
    ondoctype: (value: string) => void
    onopentag: (tag: Tag) => void
    onclosetag: (tag: string) => void
    ontext: (value: string) => void
    oncdata: (value: string) => void
    write(xml: string): Parser
    close(): Parser
  }
  export function parser(strict: true, options: { xmlns: true; strictEntities: true }): Parser
}
