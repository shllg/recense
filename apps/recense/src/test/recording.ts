// Synthetic MP4 container with an isom file-type box and a byte pattern for range assertions.
export const mp4 = Buffer.concat([
  Buffer.from("000000146674797069736f6d0000000069736f6d000001086d646174", "hex"),
  Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
]);

// EBML header with the WebM document type.
export const webm = Buffer.from("1a45dfa3874282847765626d", "hex");
