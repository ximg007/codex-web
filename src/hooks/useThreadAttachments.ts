import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { buildUploadPaths, readFileAsBase64, type UploadProgress } from "@/lib/attachments";
import type { CodexClient } from "@/lib/codex-client";
import { toUtf8String } from "@/lib/text-encoding";

export interface DraftInsertRequest {
  nonce: number;
  text: string;
  replace?: boolean;
  threadId?: string | null;
}

export interface DroppedFilesBatch {
  nonce: number;
  files: File[];
  threadId?: string | null;
}

export function useThreadAttachments({
  client,
  codexHome,
  threadId,
}: {
  client: CodexClient;
  codexHome: string | null | undefined;
  threadId: string | null;
}) {
  const [draftInsert, setDraftInsert] = useState<DraftInsertRequest | null>(null);
  const [droppedFiles, setDroppedFiles] = useState<DroppedFilesBatch | null>(null);
  const [openFilePickerNonce, setOpenFilePickerNonce] = useState(0);
  const [paneDragging, setPaneDragging] = useState(false);
  const paneDragDepthRef = useRef(0);

  useEffect(() => {
    setDraftInsert(null);
    setDroppedFiles(null);
    setOpenFilePickerNonce(0);
    paneDragDepthRef.current = 0;
    setPaneDragging(false);
  }, [threadId]);

  const handleUploadFile = useCallback(
    async (file: File, onProgress?: (progress: UploadProgress) => void): Promise<{ path: string }> => {
      const { dirPath, filePath } = buildUploadPaths(codexHome, threadId, file.name);
      const dataBase64 = await readFileAsBase64(
        file,
        onProgress && ((ratio: number) => onProgress({ phase: "reading", ratio })),
      );
      await client.createDirectory(dirPath, true);
      await client.writeFile(
        filePath,
        dataBase64,
        onProgress &&
          ((ratio: number) =>
            onProgress(ratio >= 1 ? { phase: "writing", ratio: null } : { phase: "sending", ratio })),
      );
      return { path: filePath };
    },
    [client, codexHome, threadId],
  );

  const handleRemoveStagedFile = useCallback(
    async (path: string) => {
      await client.removeFile(path, false);
    },
    [client],
  );

  const insertIntoComposer = useCallback(
    (textToInsert: string, replace = false) => {
      const cleanText = toUtf8String(textToInsert);
      if (!cleanText || !threadId) return;
      setDraftInsert({
        nonce: Date.now() + Math.random(),
        text: cleanText,
        replace,
        threadId,
      });
    },
    [threadId],
  );

  const consumeDraftInsert = useCallback((nonce: number) => {
    setDraftInsert((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const consumeDroppedFiles = useCallback((nonce: number) => {
    setDroppedFiles((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const consumeOpenFilePicker = useCallback((nonce: number) => {
    setOpenFilePickerNonce((prev) => (prev === nonce ? 0 : prev));
  }, []);

  const triggerFilePicker = useCallback(() => {
    setOpenFilePickerNonce((n) => n + 1);
  }, []);

  const handlePaneDragEnter = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    paneDragDepthRef.current += 1;
    setPaneDragging(true);
  }, []);

  const handlePaneDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handlePaneDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    paneDragDepthRef.current = Math.max(0, paneDragDepthRef.current - 1);
    if (paneDragDepthRef.current === 0) {
      setPaneDragging(false);
    }
  }, []);

  const handlePaneDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    paneDragDepthRef.current = 0;
    setPaneDragging(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0 && threadId) {
      setDroppedFiles({ nonce: Date.now() + Math.random(), files, threadId });
    }
  }, [threadId]);

  return {
    draftInsert,
    droppedFiles,
    openFilePickerNonce,
    paneDragging,
    handleUploadFile,
    handleRemoveStagedFile,
    insertIntoComposer,
    consumeDraftInsert,
    consumeDroppedFiles,
    consumeOpenFilePicker,
    triggerFilePicker,
    handlePaneDragEnter,
    handlePaneDragOver,
    handlePaneDragLeave,
    handlePaneDrop,
  };
}
