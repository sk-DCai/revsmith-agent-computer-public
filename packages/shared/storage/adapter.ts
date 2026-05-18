import type { LocalStorageUri } from "./uri";

export type StorageProvider = "convex" | "local" | "daytona_legacy_readonly";

export interface ConvexStoragePointer {
  provider: "convex";
  storageId: string;
}

export interface LocalStoragePointer {
  provider: "local";
  uri: LocalStorageUri;
}

export interface DaytonaLegacyReadonlyPointer {
  provider: "daytona_legacy_readonly";
  sandboxId: string;
  workspacePath: `/workspace/${string}`;
}

export type StoragePointer =
  | ConvexStoragePointer
  | LocalStoragePointer
  | DaytonaLegacyReadonlyPointer;

export interface StorageObjectMetadata {
  contentType: string;
  size: number;
  sha256?: string;
  updatedAt?: number;
}

export interface StorageReadResult {
  bytes: Uint8Array;
  metadata: StorageObjectMetadata;
}

export interface StorageWriteInput {
  bytes: Uint8Array;
  contentType: string;
  sha256?: string;
}

export interface StorageAdapter {
  readBytes(pointer: StoragePointer): Promise<StorageReadResult>;
  stat(pointer: StoragePointer): Promise<StorageObjectMetadata>;
  writeBytes(
    pointer: ConvexStoragePointer | LocalStoragePointer,
    input: StorageWriteInput,
  ): Promise<void>;
  signedUrl(pointer: StoragePointer, opts?: { expiresInSeconds?: number }): Promise<string>;
  delete(pointer: ConvexStoragePointer | LocalStoragePointer): Promise<void>;
}
