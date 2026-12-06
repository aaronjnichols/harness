// Server-sent events over a fetch body.
export interface SSEEvent { event: string; data: string }

export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<SSEEvent> {
  const decoder = new TextDecoder();
  let buf = "";
  let event = "", data: string[] = [];
  const flush = (): SSEEvent | null => {
    if (!data.length && !event) return null;
    const e = { event: event || "message", data: data.join("\n") };
    event = ""; data = [];
    return e;
  };
  for await (const chunk of body as any as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.search(/\r?\n/)) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(buf[i] === "\r" ? i + 2 : i + 1);
      if (line === "") { const e = flush(); if (e) yield e; continue; }
      if (line.startsWith(":")) continue;
      const c = line.indexOf(":");
      const field = c < 0 ? line : line.slice(0, c);
      let value = c < 0 ? "" : line.slice(c + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
  }
  buf += decoder.decode();
  if (buf) { const line = buf; if (line.startsWith("data:")) data.push(line.slice(5).trimStart()); }
  const e = flush(); if (e) yield e;
}
