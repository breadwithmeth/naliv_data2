// End-of-central-directory record for an empty ZIP archive.
export const emptyZip = new Uint8Array(22);
emptyZip.set([0x50, 0x4b, 0x05, 0x06]);
