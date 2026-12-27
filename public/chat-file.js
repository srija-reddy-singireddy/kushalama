// Runs on the reporter's own phone. Takes the chat's text out of an exported file, so photos,
// videos and older messages are never uploaded.

const MOST = 3_000_000;

/**
 * @param {Blob & { name?: string }} file A .txt or .zip from WhatsApp's "Export chat".
 * @param {number} [biggest] The most the chat may unpack to, whatever the file says about its size.
 */
export async function chatText(file, biggest = 100_000_000) {
  const start = new DataView(await file.slice(0, 4).arrayBuffer());
  const zipped = start.byteLength === 4 && start.getUint32(0, true) === 0x04034b50;
  if (!zipped && !/\.txt$/i.test(file.name ?? "")) throw new Error("Choose the file WhatsApp made. Its name ends in .zip or .txt.");
  const text = await (zipped ? await unzipChat(file, biggest) : file).text();
  // The newest messages are at the end.
  return text.length > MOST ? text.slice(text.indexOf("\n", text.length - MOST) + 1) : text;
}

const broken = () => new Error("That file couldn't be opened. Export the chat again, and choose Without media.");

/** Zip files end with a list of what is inside. Only the chat itself is read, however big the rest is. */
async function unzipChat(file, biggest) {
  const tailStart = Math.max(0, file.size - 65_557);
  const tail = new DataView(await file.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw broken();
  const listAt = tail.getUint32(end + 16, true);
  const list = new DataView(await file.slice(listAt, listAt + tail.getUint32(end + 12, true)).arrayBuffer());
  const texts = [];
  for (let at = 0; at + 46 <= list.byteLength && list.getUint32(at, true) === 0x02014b50;) {
    const [nameSize, extra, comment] = [28, 30, 32].map((o) => list.getUint16(at + o, true));
    const name = new TextDecoder().decode(new Uint8Array(list.buffer, at + 46, nameSize));
    if (/\.txt$/i.test(name)) {
      texts.push({ name, method: list.getUint16(at + 10, true), size: list.getUint32(at + 20, true), full: list.getUint32(at + 24, true), start: list.getUint32(at + 42, true) });
    }
    at += 46 + nameSize + extra + comment;
  }
  // A document someone shared may be a .txt as well.
  const chat = texts.find((t) => /(^|\/)(_chat|whatsapp chat[^/]*)\.txt$/i.test(t.name)) ?? texts.sort((a, b) => b.full - a.full)[0];
  if (!chat) throw new Error("There is no chat in that file. In WhatsApp, use Export chat and choose that file.");
  if (chat.full > biggest) throw broken();
  const head = new DataView(await file.slice(chat.start, chat.start + 30).arrayBuffer());
  const from = chat.start + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const packed = file.slice(from, from + chat.size);
  if (chat.method === 0) return packed;
  if (chat.method !== 8) throw broken();
  let size = 0;
  const count = new TransformStream({ transform(chunk, out) { if ((size += chunk.length) > biggest) out.error(broken()); else out.enqueue(chunk); } });
  try { return await new Response(packed.stream().pipeThrough(new DecompressionStream("deflate-raw")).pipeThrough(count)).blob(); }
  catch { throw broken(); }
}
