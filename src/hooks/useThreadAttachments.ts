import { useCallback, useRef, useState, type DragEvent } from "react";
import { buildUploadPaths, readFileAsBase64 } from "@/lib/attachments";
import type { CodexClient } from "@/lib/codex-client";

export interface DraftInsertRequest {
  nonce: number;
  text: string;
  replace?: boolean;
}

export interface DroppedFilesBatch {
  nonce: number;
  files: File[];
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

  const handleUploadFile = useCallback(
    async (file: File): Promise<{ path: string }> => {
      const { dirPath, filePath } = buildUploadPaths(codexHome, threadId, file.name);
      const dataBase64 = await readFileAsBase64(file);
      await client.createDirectory(dirPath, true);
      await client.writeFile(filePath, dataBase64);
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

  const insertIntoComposer = useCallback((textToInsert: string, replace = false) => {
    if (!textToInsert) return;
    setDraftInsert({ nonce: Date.now() + Math.random(), text: textToInsert, replace });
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
    if (files.length > 0) {
      setDroppedFiles({ nonce: Date.now() + Math.random(), files });
    }
  }, []);

  return {
    draftInsert,
    droppedFiles,
    openFilePickerNonce,
    paneDragging,
    handleUploadFile,
    handleRemoveStagedFile,
    insertIntoComposer,
    triggerFilePicker,
    handlePaneDragEnter,
    handlePaneDragOver,
    handlePaneDragLeave,
    handlePaneDrop,
  };
}
