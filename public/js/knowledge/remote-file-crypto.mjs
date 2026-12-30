// R2 narrow shared browser/Node interface. No raw key access or file I/O.
export {FILE_MAX,FILE_CHUNK,FILE_BATCH_MAX,FILE_WIRE_MAX,fileManifest,fileManifestHash,
  deriveFileTransfer,encryptFileFrame,decryptFileFrame,closeFileTransfer,
  encodeFileBatch,decodeFileBatch} from './remote-crypto.mjs';
