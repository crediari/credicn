"use client";

import type { CellValue } from "exceljs";
import {
  AlertCircle,
  Archive,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  File,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  LoaderCircle,
  Maximize2,
  Presentation,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask, TextLayer } from "pdfjs-dist";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "@/lib/utils";

import styles from "./file-viewer-pdf.module.css";

type FileSource = string | Blob | ArrayBuffer | Uint8Array;

type FileViewerFile = {
  id?: string | number;
  name: string;
  size?: number;
  type?: string;
  source?: FileSource;
};

type FilePreviewKind =
  | "image"
  | "pdf"
  | "video"
  | "audio"
  | "text"
  | "spreadsheet"
  | "office"
  | "unsupported";

// Return a PDF rendition without replacing the original file used for downloads.
type FileViewerOfficePreview = (
  file: FileViewerFile,
  source: FileSource,
  signal: AbortSignal,
) => FileSource | Promise<FileSource>;

type FileViewerRenderContext = {
  file: FileViewerFile;
  kind: FilePreviewKind;
  source: FileSource;
  sourceUrl: string;
};

type FileViewerLabels = {
  close: string;
  download: string;
  loading: string;
  next: string;
  previous: string;
  unsupportedDescription: string;
  unsupportedTitle: string;
};

type FileViewerProps = {
  files: FileViewerFile[];
  open?: boolean;
  defaultOpen?: boolean;
  activeIndex?: number;
  defaultActiveIndex?: number;
  className?: string;
  labels?: Partial<FileViewerLabels>;
  resolveFile?: (file: FileViewerFile, signal: AbortSignal) => FileSource | Promise<FileSource>;
  onActiveIndexChange?: (index: number) => void;
  onDownload?: (file: FileViewerFile) => void | Promise<void>;
  onError?: (error: unknown, file: FileViewerFile) => void;
  onOpenChange?: (open: boolean) => void;
  renderPreview?: (context: FileViewerRenderContext) => ReactNode;
  officePreview?: FileViewerOfficePreview;
  pdfWorkerSrc?: string;
};

type ScrollLockSnapshot = {
  bodyLeft: string;
  bodyOverflow: string;
  bodyPaddingRight: string;
  bodyPosition: string;
  bodyRight: string;
  bodyTop: string;
  bodyWidth: string;
  htmlOverflow: string;
  scrollX: number;
  scrollY: number;
};

let scrollLockCount = 0;
let scrollLockSnapshot: ScrollLockSnapshot | null = null;

const defaultLabels: FileViewerLabels = {
  close: "Close",
  download: "Download file",
  loading: "Loading preview...",
  next: "Next file",
  previous: "Previous file",
  unsupportedDescription:
    "This format cannot be previewed in the browser, but you can still download it.",
  unsupportedTitle: "Preview unavailable",
};

const extensionGroups = {
  image: ["avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "svg", "webp"],
  pdf: ["pdf"],
  office: ["doc", "docx", "docm", "ppt", "pptx", "pptm", "xls", "xlsb", "odt", "odp", "ods", "rtf"],
  video: ["m4v", "mov", "mp4", "ogv", "webm"],
  audio: ["aac", "flac", "m4a", "mp3", "oga", "ogg", "wav"],
  text: [
    "css",
    "env",
    "html",
    "ini",
    "java",
    "js",
    "json",
    "jsx",
    "log",
    "md",
    "mdx",
    "py",
    "sql",
    "toml",
    "ts",
    "tsx",
    "txt",
    "xml",
    "yaml",
    "yml",
  ],
  spreadsheet: ["csv", "tsv", "xlsx", "xlsm"],
} satisfies Record<Exclude<FilePreviewKind, "unsupported">, string[]>;

const extensionKinds: [Exclude<FilePreviewKind, "unsupported">, readonly string[]][] = [
  ["image", extensionGroups.image],
  ["pdf", extensionGroups.pdf],
  ["video", extensionGroups.video],
  ["audio", extensionGroups.audio],
  ["text", extensionGroups.text],
  ["spreadsheet", extensionGroups.spreadsheet],
  ["office", extensionGroups.office],
];

const mimeGroups: [FilePreviewKind, string][] = [
  ["spreadsheet", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["spreadsheet", "application/vnd.ms-excel.sheet.macroenabled.12"],
  ["spreadsheet", "text/csv"],
  ["spreadsheet", "text/tab-separated-values"],
  ["office", "application/vnd.openxmlformats-officedocument.wordprocessingml"],
  ["office", "application/vnd.openxmlformats-officedocument.presentationml"],
  ["office", "application/vnd.ms-word"],
  ["office", "application/msword"],
  ["office", "application/vnd.ms-powerpoint"],
  ["office", "application/vnd.ms-excel"],
  ["office", "application/vnd.oasis.opendocument"],
  ["office", "application/rtf"],
  ["image", "image/"],
  ["video", "video/"],
  ["audio", "audio/"],
  ["pdf", "application/pdf"],
  ["text", "text/"],
];

function getExtension(name: string) {
  return name.includes(".") ? (name.split(".").pop()?.toLowerCase() ?? "") : "";
}

function getFilePreviewKind(file: Pick<FileViewerFile, "name" | "type">): FilePreviewKind {
  const extension = getExtension(file.name);
  const byExtension = extensionKinds.find(([, values]) => values.includes(extension))?.[0];

  if (byExtension) return byExtension;

  const mimeType = file.type?.toLowerCase() ?? "";
  return mimeGroups.find(([, prefix]) => mimeType.startsWith(prefix))?.[0] ?? "unsupported";
}

function formatFileSize(size?: number) {
  if (size === undefined) return null;
  if (size === 0) return "0 B";

  const units = ["B", "KB", "MB", "GB", "TB"];
  const unitIndex = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1);
  const value = size / 1024 ** unitIndex;

  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: value < 10 ? 1 : 0 }).format(value)} ${units[unitIndex]}`;
}

function sourceToBlob(source: Exclude<FileSource, string>, type?: string) {
  if (source instanceof Blob) return source;
  if (source instanceof ArrayBuffer) return new Blob([source], { type });

  const copy = new ArrayBuffer(source.byteLength);
  new Uint8Array(copy).set(source);
  return new Blob([copy], { type });
}

async function sourceToArrayBuffer(source: FileSource, signal?: AbortSignal) {
  if (typeof source === "string") {
    const response = await fetch(source, { signal });
    if (!response.ok) throw new Error(`Could not load file (${response.status})`);
    return response.arrayBuffer();
  }

  if (source instanceof Blob) return source.arrayBuffer();
  if (source instanceof ArrayBuffer) return source;
  const copy = new ArrayBuffer(source.byteLength);
  new Uint8Array(copy).set(source);
  return copy;
}

function useControllableState<T>({
  value,
  defaultValue,
  onChange,
}: {
  value: T | undefined;
  defaultValue: T;
  onChange?: (value: T) => void;
}) {
  const [internalValue, setInternalValue] = useState(defaultValue);
  const currentValue = value ?? internalValue;

  const setValue = useCallback(
    (nextValue: T) => {
      if (value === undefined) setInternalValue(nextValue);
      onChange?.(nextValue);
    },
    [onChange, value],
  );

  return [currentValue, setValue] as const;
}

function lockDocumentScroll() {
  scrollLockCount += 1;
  if (scrollLockCount > 1) return;

  const { body, documentElement } = document;
  const scrollbarWidth = Math.max(0, window.innerWidth - documentElement.clientWidth);
  const bodyPaddingRight = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0;

  scrollLockSnapshot = {
    bodyLeft: body.style.left,
    bodyOverflow: body.style.overflow,
    bodyPaddingRight: body.style.paddingRight,
    bodyPosition: body.style.position,
    bodyRight: body.style.right,
    bodyTop: body.style.top,
    bodyWidth: body.style.width,
    htmlOverflow: documentElement.style.overflow,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
  };

  documentElement.style.overflow = "hidden";
  body.style.overflow = "hidden";
  body.style.position = "fixed";
  body.style.top = `-${scrollLockSnapshot.scrollY}px`;
  body.style.left = `-${scrollLockSnapshot.scrollX}px`;
  body.style.right = "0";
  body.style.width = "100%";
  if (scrollbarWidth > 0) body.style.paddingRight = `${bodyPaddingRight + scrollbarWidth}px`;
}

function unlockDocumentScroll() {
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount > 0 || !scrollLockSnapshot) return;

  const { body, documentElement } = document;
  const snapshot = scrollLockSnapshot;
  scrollLockSnapshot = null;

  documentElement.style.overflow = snapshot.htmlOverflow;
  body.style.overflow = snapshot.bodyOverflow;
  body.style.position = snapshot.bodyPosition;
  body.style.top = snapshot.bodyTop;
  body.style.left = snapshot.bodyLeft;
  body.style.right = snapshot.bodyRight;
  body.style.width = snapshot.bodyWidth;
  body.style.paddingRight = snapshot.bodyPaddingRight;
  window.scrollTo(snapshot.scrollX, snapshot.scrollY);
}

function FileViewer({
  files,
  open: controlledOpen,
  defaultOpen = false,
  activeIndex: controlledActiveIndex,
  defaultActiveIndex = 0,
  className,
  labels: labelOverrides,
  resolveFile,
  onActiveIndexChange,
  onDownload,
  onError,
  onOpenChange,
  renderPreview,
  officePreview,
  pdfWorkerSrc,
}: FileViewerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useControllableState({
    value: controlledOpen,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  });
  const [activeIndex, setActiveIndex] = useControllableState({
    value: controlledActiveIndex,
    defaultValue: defaultActiveIndex,
    onChange: onActiveIndexChange,
  });
  const [resolvedSource, setResolvedSource] = useState<FileSource | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [officePdfSource, setOfficePdfSource] = useState<FileSource | null>(null);
  const [pdfPage, setPdfPage] = useState(1);
  const [pdfPageCount, setPdfPageCount] = useState(0);
  const [pageRequest, setPageRequest] = useState<{ page: number } | null>(null);
  const overlayPointerRef = useRef(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [imageZoom, setImageZoom] = useState(1);
  const [imageRotation, setImageRotation] = useState(0);
  const labels = { ...defaultLabels, ...labelOverrides };
  const safeIndex = files.length ? Math.min(Math.max(activeIndex, 0), files.length - 1) : 0;
  const currentFile = files[safeIndex];
  const previewKind = currentFile ? getFilePreviewKind(currentFile) : "unsupported";
  const canNavigate = files.length > 1;
  const isPdf =
    previewKind === "pdf" || (previewKind === "office" && typeof officePreview === "function");

  useEffect(() => {
    if (!open) return undefined;
    lockDocumentScroll();
    return unlockDocumentScroll;
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      closeButtonRef.current?.focus({ preventScroll: true });
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (activeIndex !== safeIndex) setActiveIndex(safeIndex);
  }, [activeIndex, safeIndex, setActiveIndex]);

  useEffect(() => {
    setImageZoom(1);
    setImageRotation(0);
    setPdfPage(1);
    setPdfPageCount(0);
    setPageRequest(null);
  }, [open, currentFile, officePreview]);

  useEffect(() => {
    if (!open || !currentFile) {
      setIsLoading(false);
      setLoadError(null);
      setResolvedSource(null);
      setSourceUrl("");
      setOfficePdfSource(null);
      return undefined;
    }

    const controller = new AbortController();
    let objectUrl = "";

    async function loadFile() {
      setIsLoading(true);
      setLoadError(null);
      setResolvedSource(null);
      setSourceUrl("");
      setOfficePdfSource(null);

      try {
        const nextSource =
          currentFile.source ?? (await resolveFile?.(currentFile, controller.signal));
        if (nextSource === undefined) throw new Error("No source was provided for this file");
        if (controller.signal.aborted) return;

        setResolvedSource(nextSource);
        if (typeof nextSource === "string") {
          setSourceUrl(nextSource);
        } else {
          objectUrl = URL.createObjectURL(sourceToBlob(nextSource, currentFile.type));
          setSourceUrl(objectUrl);
        }
        if (previewKind === "office" && typeof officePreview === "function") {
          const pdfSource = await officePreview(currentFile, nextSource, controller.signal);
          if (controller.signal.aborted) return;
          setOfficePdfSource(pdfSource);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setLoadError(error);
        onError?.(error, currentFile);
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    }

    void loadFile();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [currentFile, officePreview, onError, open, previewKind, resolveFile]);

  const move = useCallback(
    (direction: -1 | 1) => {
      if (!files.length) return;
      // Keep focus inside the dialog when changing file kinds removes the focused control.
      closeButtonRef.current?.focus({ preventScroll: true });
      setActiveIndex((safeIndex + direction + files.length) % files.length);
    },
    [files.length, safeIndex, setActiveIndex],
  );

  useEffect(() => {
    if (!open) return undefined;

    function handleKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (event.target instanceof Element &&
          event.target.closest(
            'input, textarea, select, [contenteditable]:not([contenteditable="false"]), audio, video, [role="slider"]',
          ))
      )
        return;

      if (event.key === "ArrowLeft" && canNavigate) {
        event.preventDefault();
        move(-1);
      } else if (event.key === "ArrowRight" && canNavigate) {
        event.preventDefault();
        move(1);
      } else if (previewKind === "image" || isPdf) {
        if (event.key === "+" || event.key === "=") {
          event.preventDefault();
          setImageZoom((value) => Math.min(value + 0.25, 4));
        } else if (event.key === "-") {
          event.preventDefault();
          setImageZoom((value) => Math.max(value - 0.25, 0.25));
        } else if (previewKind === "image" && event.key.toLowerCase() === "r") {
          event.preventDefault();
          setImageRotation((value) => (value + 90) % 360);
        } else if (event.key === "0") {
          event.preventDefault();
          setImageZoom(1);
          setImageRotation(0);
        }
      }
    }

    const dialog = dialogRef.current;
    dialog?.addEventListener("keydown", handleKeyDown);
    return () => dialog?.removeEventListener("keydown", handleKeyDown);
  }, [canNavigate, isPdf, move, open, previewKind]);

  async function handleDownload() {
    if (!currentFile || !resolvedSource) return;
    setIsDownloading(true);

    try {
      if (onDownload) {
        await onDownload(currentFile);
        return;
      }

      const link = document.createElement("a");
      link.download = currentFile.name;
      link.href = sourceUrl;
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      onError?.(error, currentFile);
    } finally {
      setIsDownloading(false);
    }
  }

  const customPreview =
    currentFile && resolvedSource && sourceUrl
      ? renderPreview?.({ file: currentFile, kind: previewKind, source: resolvedSource, sourceUrl })
      : null;

  return (
    <dialog
      aria-label={currentFile ? `Preview of ${currentFile.name}` : "File viewer"}
      className={cn(
        "dark fixed inset-0 z-50 m-0 hidden h-dvh max-h-none w-screen max-w-none bg-transparent p-0 text-foreground backdrop:bg-background/80 open:flex",
        className,
      )}
      style={{ colorScheme: "dark" }}
      onPointerDownCapture={(event) => {
        const target = event.target;
        overlayPointerRef.current =
          event.isPrimary &&
          event.button === 0 &&
          target instanceof Element &&
          !!target.closest("[data-viewer-backdrop]") &&
          !target.closest("[data-viewer-content]");
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          setOpen(false);
        }
      }}
      onClick={(event) => {
        const target = event.target;
        if (
          overlayPointerRef.current &&
          target instanceof Element &&
          target.closest("[data-viewer-backdrop]") &&
          !target.closest("[data-viewer-content]")
        )
          setOpen(false);
        overlayPointerRef.current = false;
      }}
      onCancel={(event) => {
        event.preventDefault();
        setOpen(false);
      }}
      onClose={() => setOpen(false)}
      ref={dialogRef}
    >
      <div className="flex min-h-0 w-full flex-col">
        <header className="flex min-h-16 shrink-0 items-center gap-3 border-b border-border bg-background/90 px-3 py-2 text-foreground backdrop-blur-sm sm:px-5">
          <FileTypeIcon file={currentFile} className="size-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold sm:text-base">
              {currentFile?.name ?? "No file"}
            </h2>
            <p className="flex gap-2 text-xs text-muted-foreground">
              {formatFileSize(currentFile?.size) && (
                <span>{formatFileSize(currentFile?.size)}</span>
              )}
              {canNavigate && (
                <span>
                  {safeIndex + 1} of {files.length}
                </span>
              )}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <ViewerButton
              label={labels.download}
              disabled={!resolvedSource || isDownloading}
              onClick={() => void handleDownload()}
            >
              {isDownloading ? <LoaderCircle className="animate-spin" /> : <Download />}
            </ViewerButton>
            <ViewerButton
              ref={closeButtonRef}
              label={labels.close}
              shortcut="Escape"
              onClick={() => setOpen(false)}
            >
              <X />
            </ViewerButton>
          </div>
        </header>

        <main
          data-viewer-backdrop
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
        >
          {isLoading && (
            <ViewerMessage
              icon={<LoaderCircle className="animate-spin" />}
              title={labels.loading}
            />
          )}

          {!isLoading && Boolean(loadError) && (
            <ViewerMessage
              icon={<AlertCircle />}
              title="Could not load the file"
              description={loadError instanceof Error ? loadError.message : undefined}
            />
          )}

          {!isLoading && !loadError && currentFile && resolvedSource && sourceUrl && (
            <div
              className="flex h-full w-full items-center justify-center"
              data-viewer-content={customPreview ? "" : undefined}
            >
              {customPreview ?? renderBuiltInPreview()}
            </div>
          )}

          {!isLoading && !loadError && !currentFile && (
            <ViewerMessage icon={<File />} title="No files to preview" />
          )}

          {!isLoading &&
            !loadError &&
            resolvedSource &&
            !customPreview &&
            previewKind !== "unsupported" && (
              <ViewerToolbar>
                {isPdf && (
                  <PageControls
                    page={pdfPage}
                    count={pdfPageCount}
                    onPageChange={(page) => setPageRequest({ page })}
                  />
                )}
                {previewKind === "image" || isPdf ? (
                  <>
                    {isPdf && <div className="mx-0.5 h-5 w-px bg-border" />}
                    <ViewerButton
                      label="Zoom out"
                      shortcut="-"
                      disabled={imageZoom <= 0.25 || (isPdf && !pdfPageCount)}
                      onClick={() => setImageZoom((value) => Math.max(value - 0.25, 0.25))}
                    >
                      <ZoomOut />
                    </ViewerButton>
                    <span className="min-w-10 text-center text-xs tabular-nums">
                      {Math.round(imageZoom * 100)}%
                    </span>
                    <ViewerButton
                      label="Zoom in"
                      shortcut="+"
                      disabled={imageZoom >= 4 || (isPdf && !pdfPageCount)}
                      onClick={() => setImageZoom((value) => Math.min(value + 0.25, 4))}
                    >
                      <ZoomIn />
                    </ViewerButton>
                    {previewKind === "image" && (
                      <ViewerButton
                        label="Rotate image"
                        shortcut="R"
                        onClick={() => setImageRotation((value) => (value + 90) % 360)}
                      >
                        <RotateCw />
                      </ViewerButton>
                    )}
                    <ViewerButton
                      label="Fit to screen"
                      className="hidden sm:inline-flex"
                      shortcut="0"
                      disabled={isPdf && !pdfPageCount}
                      onClick={() => {
                        setImageZoom(1);
                        setImageRotation(0);
                      }}
                    >
                      <Maximize2 />
                    </ViewerButton>
                  </>
                ) : (
                  <span className="px-3 text-xs font-medium whitespace-nowrap">
                    {
                      {
                        audio: "Audio",
                        video: "Video",
                        text: "Text",
                        spreadsheet: "Spreadsheet",
                        office: "Office document",
                      }[previewKind]
                    }
                  </span>
                )}
                <div className="mx-0.5 h-5 w-px bg-border" />
                <ViewerButton
                  label={labels.download}
                  disabled={isDownloading}
                  onClick={() => void handleDownload()}
                >
                  {isDownloading ? <LoaderCircle className="animate-spin" /> : <Download />}
                </ViewerButton>
              </ViewerToolbar>
            )}

          {canNavigate && (
            <>
              <ViewerButton
                label={labels.previous}
                shortcut="ArrowLeft"
                className="absolute top-1/2 left-3 z-10 size-11 -translate-y-1/2 rounded-full border border-border bg-background/90 text-foreground shadow-lg backdrop-blur-sm"
                onClick={() => move(-1)}
              >
                <ChevronLeft />
              </ViewerButton>
              <ViewerButton
                label={labels.next}
                shortcut="ArrowRight"
                className="absolute top-1/2 right-3 z-10 size-11 -translate-y-1/2 rounded-full border border-border bg-background/90 text-foreground shadow-lg backdrop-blur-sm"
                onClick={() => move(1)}
              >
                <ChevronRight />
              </ViewerButton>
            </>
          )}
        </main>
      </div>
    </dialog>
  );

  function renderBuiltInPreview() {
    if (!currentFile || !resolvedSource) return null;

    if (previewKind === "image") {
      return (
        <ImagePreview
          key={sourceUrl}
          name={currentFile.name}
          sourceUrl={sourceUrl}
          zoom={imageZoom}
          rotation={imageRotation}
          onZoomChange={setImageZoom}
        />
      );
    }

    if (isPdf) {
      return (
        <PdfPreview
          key={sourceUrl}
          source={officePdfSource ?? resolvedSource}
          name={currentFile.name}
          pageRequest={pageRequest}
          onPageChange={setPdfPage}
          zoom={imageZoom}
          workerSrc={pdfWorkerSrc}
          onPageCount={setPdfPageCount}
          onZoomChange={setImageZoom}
          onError={(error) => onError?.(error, currentFile)}
        />
      );
    }

    if (previewKind === "office") {
      return (
        <ViewerMessage
          icon={<FileText />}
          title="Office preview unavailable"
          description="Configure PDF conversion with officePreview. The original file is still available to download."
        />
      );
    }

    if (previewKind === "video") {
      return (
        <div className="flex h-full w-full items-center justify-center p-6 sm:p-12">
          <video
            data-viewer-content
            className="max-h-full max-w-full rounded-xl bg-background shadow-2xl"
            controls
            src={sourceUrl}
          >
            <track kind="captions" src={emptyCaptionsUrl} srcLang="en" />
            Your browser does not support video playback.
          </video>
        </div>
      );
    }

    if (previewKind === "audio") {
      return (
        <div className="flex h-full w-full items-center justify-center p-6">
          <div
            data-viewer-content
            className="w-full max-w-xl rounded-3xl border bg-background p-8 text-center shadow-xl"
          >
            <FileAudio className="mx-auto mb-5 size-14 text-muted-foreground" />
            <p className="mb-6 truncate font-medium">{currentFile.name}</p>
            <audio data-viewer-content className="w-full" controls src={sourceUrl}>
              <track kind="captions" src={emptyCaptionsUrl} srcLang="en" />
              Your browser does not support audio playback.
            </audio>
          </div>
        </div>
      );
    }

    if (previewKind === "text") {
      return <TextPreview key={sourceUrl} source={resolvedSource} />;
    }

    if (previewKind === "spreadsheet") {
      return (
        <div className="h-full w-full p-3 sm:p-6">
          <SpreadsheetPreview
            key={sourceUrl}
            extension={getExtension(currentFile.name)}
            source={resolvedSource}
          />
        </div>
      );
    }

    return (
      <ViewerMessage
        icon={<AlertCircle />}
        title={labels.unsupportedTitle}
        description={labels.unsupportedDescription}
        action={
          <button
            className="inline-flex h-10 items-center justify-center gap-2 rounded-3xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
            disabled={isDownloading}
            onClick={() => void handleDownload()}
            type="button"
          >
            {isDownloading ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Download className="size-4" />
            )}
            {labels.download}
          </button>
        }
      />
    );
  }
}

function ViewerToolbar({ children }: { children: ReactNode }) {
  return (
    <div
      data-viewer-content
      role="toolbar"
      aria-label="Preview controls"
      className="absolute bottom-5 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-popover/95 p-1.5 text-popover-foreground shadow-xl backdrop-blur-md"
    >
      {children}
    </div>
  );
}

function PageControls({
  page,
  count,
  onPageChange,
}: {
  page: number;
  count: number;
  onPageChange: (page: number) => void;
}) {
  const [draft, setDraft] = useState(String(page));
  useEffect(() => setDraft(String(page)), [page]);

  function commit() {
    const value = Number(draft);
    const nextPage = Number.isInteger(value) && value > 0 ? Math.min(value, count) : page;
    if (count > 0) onPageChange(nextPage);
    setDraft(String(count > 0 ? nextPage : page));
  }

  return (
    <div className="flex items-center gap-0.5">
      <form
        className="flex items-center gap-1 text-xs tabular-nums"
        onSubmit={(event) => {
          event.preventDefault();
          commit();
        }}
      >
        <input
          aria-label="Current page"
          className="h-8 w-9 rounded-md border border-transparent bg-transparent text-center focus:border-input focus:bg-background focus:outline-ring"
          inputMode="numeric"
          type="text"
          disabled={!count}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
        />
        <span className="whitespace-nowrap text-muted-foreground">/ {count || "—"}</span>
        <button type="submit" className="sr-only" disabled={!count}>
          Go to page
        </button>
      </form>
    </div>
  );
}

function PdfPreview({
  source,
  name,
  pageRequest,
  zoom,
  workerSrc,
  onPageCount,
  onPageChange,
  onZoomChange,
  onError,
}: {
  source: FileSource;
  name: string;
  pageRequest: { page: number } | null;
  zoom: number;
  workerSrc?: string;
  onPageCount: (count: number) => void;
  onPageChange: (page: number) => void;
  onZoomChange: React.Dispatch<React.SetStateAction<number>>;
  onError?: (error: unknown) => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const errorCallbackRef = useRef(onError);
  const frameRef = useRef(0);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [width, setWidth] = useState(0);
  const [pageSize, setPageSize] = useState({ width: 612, height: 792 });
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    errorCallbackRef.current = onError;
  }, [onError]);
  useWheelZoom(viewportRef, onZoomChange, true);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let task: PDFDocumentLoadingTask | undefined;
    setPdf(null);
    setError(null);
    onPageCount(0);
    onPageChange(1);
    viewportRef.current?.scrollTo(0, 0);

    async function load() {
      try {
        const pdfjs = await import("pdfjs-dist");
        const bundledWorker =
          workerSrc ?? (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        const buffer = await sourceToArrayBuffer(source, controller.signal);
        if (controller.signal.aborted) return;
        // PDF.js transfers its input to a worker; preserve the original download buffer.
        pdfjs.GlobalWorkerOptions.workerSrc = bundledWorker;
        task = pdfjs.getDocument({ data: new Uint8Array(buffer.slice(0)), useSystemFonts: true });
        const document = await task.promise;
        const firstPage = await document.getPage(1);
        if (controller.signal.aborted) return;
        const initial = firstPage.getViewport({ scale: 1 });
        setPageSize({ width: initial.width, height: initial.height });
        setPdf(document);
        onPageCount(document.numPages);
      } catch (nextError) {
        if (controller.signal.aborted) return;
        setError(nextError);
        errorCallbackRef.current?.(nextError);
      }
    }
    void load();
    return () => {
      controller.abort();
      if (task) void task.destroy().catch(() => {});
    };
  }, [onPageChange, onPageCount, source, workerSrc]);

  const scale = Math.min(Math.max(1, width - 24) / pageSize.width, 1.5) * zoom;

  const previousScaleRef = useRef(scale);
  useLayoutEffect(() => {
    const root = viewportRef.current;
    const ratio = scale / previousScaleRef.current;
    previousScaleRef.current = scale;
    if (!root || !pdf || ratio === 1) return;
    root.scrollTop = (root.scrollTop + root.clientHeight / 2) * ratio - root.clientHeight / 2;
    root.scrollLeft = (root.scrollLeft + root.clientWidth / 2) * ratio - root.clientWidth / 2;
  }, [pdf, scale]);

  const updateCurrentPage = useCallback(() => {
    const root = viewportRef.current;
    const pages = pagesRef.current?.children;
    if (!root || !pages?.length) return;
    const readingLine = root.getBoundingClientRect().top + root.clientHeight * 0.35;
    // Find the page crossing the reading line without scanning a long document.
    let low = 0;
    let high = pages.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (pages[middle].getBoundingClientRect().bottom < readingLine) low = middle + 1;
      else high = middle;
    }
    onPageChange(low + 1);
  }, [onPageChange]);

  useEffect(() => {
    updateCurrentPage();
    return () => cancelAnimationFrame(frameRef.current);
  }, [pdf, scale, updateCurrentPage]);

  useEffect(() => {
    const root = viewportRef.current;
    const target = pagesRef.current?.children[(pageRequest?.page ?? 1) - 1];
    if (!root || !target || !pageRequest) return;
    root.scrollTo({
      top:
        root.scrollTop + target.getBoundingClientRect().top - root.getBoundingClientRect().top - 12,
    });
    updateCurrentPage();
  }, [pageRequest, updateCurrentPage]);

  /* eslint-disable jsx-a11y/no-noninteractive-tabindex -- A scroll region needs keyboard focus for native PageUp/PageDown navigation. */
  return (
    <div
      ref={viewportRef}
      className="relative h-full w-full overflow-auto overscroll-contain focus-visible:outline-none"
      aria-label={`Pages of ${name}`}
      role="region"
      tabIndex={0}
      aria-busy={!pdf && !error}
      onScroll={() => {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = requestAnimationFrame(updateCurrentPage);
      }}
    >
      {pdf && width > 0 && (
        <div ref={pagesRef} className="flex w-max min-w-full flex-col items-center gap-3 p-3">
          {Array.from({ length: pdf.numPages }, (_, index) => (
            <PdfPage
              key={index + 1}
              pdf={pdf}
              page={index + 1}
              name={name}
              scale={scale}
              initialSize={pageSize}
              viewportRef={viewportRef}
              onError={(nextError) => errorCallbackRef.current?.(nextError)}
            />
          ))}
        </div>
      )}
      {(!pdf || !!error) && (
        <div className="absolute inset-0 flex items-center justify-center">
          <ViewerMessage
            icon={error ? <AlertCircle /> : <LoaderCircle className="animate-spin" />}
            title={error ? "Could not read the PDF" : "Loading PDF..."}
            description={error instanceof Error ? error.message : undefined}
          />
        </div>
      )}
    </div>
  );
  /* eslint-enable jsx-a11y/no-noninteractive-tabindex */
}

function PdfPage({
  pdf,
  page,
  name,
  scale,
  initialSize,
  viewportRef,
  onError,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  name: string;
  scale: number;
  initialSize: { width: number; height: number };
  viewportRef: React.RefObject<HTMLDivElement | null>;
  onError?: (error: unknown) => void;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const errorCallbackRef = useRef(onError);
  const [size, setSize] = useState(initialSize);
  const [nearViewport, setNearViewport] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    errorCallbackRef.current = onError;
  }, [onError]);

  useEffect(() => {
    const element = pageRef.current;
    if (!element) return undefined;
    const observer = new IntersectionObserver(([entry]) => setNearViewport(entry.isIntersecting), {
      root: viewportRef.current,
      rootMargin: "100% 0px",
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewportRef]);

  useEffect(() => {
    const canvasHost = canvasHostRef.current;
    const textLayerHost = textLayerRef.current;
    if (!nearViewport || !canvasHost || !textLayerHost) return undefined;
    let cancelled = false;
    let task: RenderTask | undefined;
    let textLayer: TextLayer | undefined;
    setLoading(true);
    setError(null);

    const render = async () => {
      try {
        const pdfPage = await pdf.getPage(page);
        if (cancelled) return;
        const original = pdfPage.getViewport({ scale: 1 });
        setSize({ width: original.width, height: original.height });
        const scaled = pdfPage.getViewport({ scale });
        const ratio = Math.min(
          window.devicePixelRatio || 1,
          2,
          Math.sqrt(16_000_000 / (scaled.width * scaled.height)),
        );
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(scaled.width * ratio);
        canvas.height = Math.ceil(scaled.height * ratio);
        canvas.style.width = `${scaled.width}px`;
        canvas.style.height = `${scaled.height}px`;
        canvas.setAttribute("aria-hidden", "true");
        task = pdfPage.render({ canvas, viewport: scaled, transform: [ratio, 0, 0, ratio, 0, 0] });
        await task.promise;
        if (cancelled) return;
        canvasHost.replaceChildren(canvas);
        setLoading(false);

        try {
          const { TextLayer: PdfTextLayer } = await import("pdfjs-dist");
          if (cancelled) return;
          textLayerHost.style.setProperty(
            "--total-scale-factor",
            String(scaled.scale * scaled.userUnit),
          );
          textLayer = new PdfTextLayer({
            textContentSource: pdfPage.streamTextContent(),
            container: textLayerHost,
            viewport: scaled,
          });
          await textLayer.render();
        } catch (nextError) {
          if (cancelled) return;
          textLayerHost.replaceChildren();
          errorCallbackRef.current?.(nextError);
        }
      } catch (nextError) {
        if (cancelled) return;
        setLoading(false);
        setError(nextError);
        errorCallbackRef.current?.(nextError);
      }
    };
    void render();
    return () => {
      cancelled = true;
      task?.cancel();
      textLayer?.cancel();
      canvasHost.replaceChildren();
      textLayerHost.replaceChildren();
    };
  }, [nearViewport, page, pdf, scale]);

  return (
    <div
      data-pdf-page={page}
      data-viewer-content
      ref={pageRef}
      className="relative shrink-0 bg-muted/40"
      style={{ width: size.width * scale, height: size.height * scale }}
      aria-busy={nearViewport && loading}
    >
      <div ref={canvasHostRef} />
      <div
        ref={textLayerRef}
        className={styles.textLayer}
        role="document"
        aria-label={`${name}, page ${page}`}
      />
      {nearViewport && (loading || !!error) && (
        <div className="absolute inset-0 flex items-center justify-center">
          {error ? (
            <ViewerMessage icon={<AlertCircle />} title={`Could not read page ${page}`} />
          ) : (
            <LoaderCircle className="size-6 animate-spin text-muted-foreground" />
          )}
        </div>
      )}
    </div>
  );
}

// One 25% step per wheel threshold, with a short throttle for trackpad inertia.
function useWheelZoom(
  viewportRef: React.RefObject<HTMLDivElement | null>,
  onZoomChange: React.Dispatch<React.SetStateAction<number>>,
  modifierOnly = false,
) {
  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return undefined;
    let accumulated = 0;
    let lastEvent = 0;
    let lastStep = -Infinity;

    function handleWheel(event: WheelEvent) {
      if (!event.deltaY || (modifierOnly && !event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      const now = performance.now();
      const delta =
        event.deltaY *
        (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element!.clientHeight : 1);
      if (now - lastEvent > 180 || Math.sign(delta) !== Math.sign(accumulated)) accumulated = 0;
      lastEvent = now;
      accumulated += Math.max(-100, Math.min(100, delta));
      if (Math.abs(accumulated) < 60 || now - lastStep < 120) return;
      const direction = Math.sign(accumulated);
      accumulated = 0;
      lastStep = now;
      onZoomChange((value) => Math.max(0.25, Math.min(4, Math.round(value * 4 - direction) / 4)));
    }
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [modifierOnly, onZoomChange, viewportRef]);
}

function ImagePreview({
  name,
  sourceUrl,
  zoom,
  rotation,
  onZoomChange,
}: {
  name: string;
  sourceUrl: string;
  zoom: number;
  rotation: number;
  onZoomChange: React.Dispatch<React.SetStateAction<number>>;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [image, setImage] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  useEffect(() => {
    const viewportElement = viewportRef.current;
    if (!viewportElement) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      setViewport({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(viewportElement);

    return () => observer.disconnect();
  }, []);

  useWheelZoom(viewportRef, onZoomChange);

  const fit =
    image.width && image.height
      ? Math.min(
          Math.max(1, viewport.width) / image.width,
          Math.max(1, viewport.height) / image.height,
          1,
        )
      : 1;
  const width = image.width * fit;
  const height = image.height * fit;
  const rotated = rotation % 180 !== 0;
  const canPan =
    !failed &&
    ((rotated ? height : width) * zoom > viewport.width ||
      (rotated ? width : height) * zoom > viewport.height);

  return (
    <div
      ref={viewportRef}
      className={cn(
        "h-full w-full overflow-auto overscroll-contain",
        canPan && "touch-none select-none",
        canPan && (isDragging ? "cursor-grabbing" : "cursor-grab"),
      )}
      onPointerDown={(event) => {
        if (
          !canPan ||
          !event.isPrimary ||
          event.button !== 0 ||
          !(event.target instanceof Element) ||
          !event.target.closest("[data-viewer-content]")
        )
          return;
        event.preventDefault();
        const element = event.currentTarget;
        dragRef.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          scrollLeft: element.scrollLeft,
          scrollTop: element.scrollTop,
        };
        element.setPointerCapture(event.pointerId);
        setIsDragging(true);
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        event.currentTarget.scrollLeft = drag.scrollLeft - (event.clientX - drag.x);
        event.currentTarget.scrollTop = drag.scrollTop - (event.clientY - drag.y);
      }}
      onPointerUp={(event) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        dragRef.current = null;
        setIsDragging(false);
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => {
        dragRef.current = null;
        setIsDragging(false);
      }}
      onLostPointerCapture={() => {
        dragRef.current = null;
        setIsDragging(false);
      }}
    >
      {failed ? (
        <div className="flex h-full items-center justify-center">
          <ViewerMessage icon={<AlertCircle />} title="Could not read the image" />
        </div>
      ) : (
        <div className="grid min-h-full w-max min-w-full place-items-center">
          <div
            data-viewer-content
            className="relative shrink-0"
            style={{
              width: (rotated ? height : width) * zoom,
              height: (rotated ? width : height) * zoom,
            }}
          >
            <img
              alt={name}
              className="absolute top-1/2 left-1/2 max-w-none object-contain"
              draggable={false}
              src={sourceUrl}
              onLoad={(event) =>
                setImage({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                })
              }
              onError={() => setFailed(true)}
              style={{
                width: width || undefined,
                height: height || undefined,
                transform: `translate(-50%, -50%) scale(${zoom}) rotate(${rotation}deg)`,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function ViewerButton({
  label,
  shortcut,
  className,
  children,
  ...props
}: React.ComponentProps<"button"> & { label: string; shortcut?: string }) {
  return (
    <button
      data-viewer-content
      aria-label={label}
      aria-keyshortcuts={shortcut}
      className={cn(
        "inline-flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4",
        className,
      )}
      title={shortcut ? `${label} (${shortcut})` : label}
      type="button"
      {...props}
    >
      {children}
    </button>
  );
}

function ViewerMessage({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div
      data-viewer-content
      className="mx-6 flex max-w-md flex-col items-center rounded-3xl border bg-background/95 p-8 text-center shadow-xl"
    >
      <div className="mb-4 grid size-14 place-items-center rounded-3xl bg-muted text-muted-foreground [&_svg]:size-7">
        {icon}
      </div>
      <p className="font-semibold">{title}</p>
      {description && (
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

function TextPreview({ source }: { source: FileSource }) {
  const [content, setContent] = useState("");
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function loadText() {
      try {
        const buffer = await sourceToArrayBuffer(source, controller.signal);
        if (buffer.byteLength > 5_000_000) throw new Error("The text file exceeds the 5 MB limit.");
        if (!controller.signal.aborted) {
          setContent(new TextDecoder().decode(buffer));
          setIsReady(true);
        }
      } catch (nextError) {
        if (!controller.signal.aborted) setError(nextError);
      }
    }

    void loadText();
    return () => controller.abort();
  }, [source]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center">
        <ViewerMessage
          icon={<AlertCircle />}
          title="Could not read the file"
          description={error instanceof Error ? error.message : undefined}
        />
      </div>
    );
  }

  if (!isReady) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoaderCircle className="size-7 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-auto p-4 sm:p-8">
      <pre
        data-viewer-content
        className="mx-auto min-h-full max-w-6xl overflow-x-auto rounded-2xl border bg-background p-5 font-mono text-xs leading-relaxed shadow-sm sm:text-sm"
      >
        <code>{content}</code>
      </pre>
    </div>
  );
}

function SpreadsheetPreview({ source, extension }: { source: FileSource; extension: string }) {
  const [sheets, setSheets] = useState<{ name: string; rows: string[][] }[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function loadSpreadsheet() {
      try {
        const buffer = await sourceToArrayBuffer(source, controller.signal);
        let nextSheets: { name: string; rows: string[][] }[];

        if (extension === "csv" || extension === "tsv") {
          const text = new TextDecoder().decode(buffer);
          nextSheets = [
            {
              name: "Data",
              rows: parseDelimitedText(text, extension === "tsv" ? "\t" : undefined),
            },
          ];
        } else {
          const { Workbook } = await import("exceljs");
          const workbook = new Workbook();
          await workbook.xlsx.load(buffer);
          nextSheets = workbook.worksheets.map((worksheet) => {
            const rows: string[][] = [];
            worksheet.eachRow({ includeEmpty: true }, (row) => {
              const values = Array.isArray(row.values) ? row.values.slice(1) : [];
              rows.push(values.map((cell) => formatCellValue(cell)));
            });
            return { name: worksheet.name, rows };
          });
        }

        if (!controller.signal.aborted) {
          setSheets(nextSheets);
          setActiveSheet(0);
          setIsReady(true);
        }
      } catch (nextError) {
        if (!controller.signal.aborted) setError(nextError);
      }
    }

    void loadSpreadsheet();
    return () => controller.abort();
  }, [extension, source]);

  const sheet = sheets[activeSheet];
  const columnCount = useMemo(
    () => Math.min(Math.max(0, ...(sheet?.rows.map((row) => row.length) ?? [])), 50),
    [sheet],
  );

  if (error) {
    return (
      <div className="flex h-full items-center justify-center">
        <ViewerMessage
          icon={<AlertCircle />}
          title="Could not read the spreadsheet"
          description={error instanceof Error ? error.message : undefined}
        />
      </div>
    );
  }

  if (!isReady) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoaderCircle className="size-7 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!sheet) {
    return (
      <div className="flex h-full items-center justify-center">
        <ViewerMessage icon={<FileSpreadsheet />} title="The spreadsheet has no visible sheets" />
      </div>
    );
  }

  return (
    <div
      data-viewer-content
      className="mx-auto flex h-full min-h-0 max-w-6xl flex-col overflow-hidden rounded-xl border bg-background shadow-xl"
    >
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-max min-w-full border-separate border-spacing-0 text-xs">
          <thead className="sticky top-0 z-10 bg-muted">
            <tr>
              <th className="sticky left-0 z-20 h-8 min-w-12 border-r border-b bg-muted px-2" />
              {Array.from({ length: columnCount }, (_, index) => (
                <th
                  className="h-8 min-w-28 border-r border-b px-3 text-center font-medium text-muted-foreground"
                  key={index}
                >
                  {columnLabel(index)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.rows.slice(0, 1_000).map((row, rowIndex) => (
              <tr key={JSON.stringify(row)}>
                <th className="sticky left-0 z-10 h-8 border-r border-b bg-muted px-2 text-center font-medium text-muted-foreground">
                  {rowIndex + 1}
                </th>
                {Array.from({ length: columnCount }, (_, cellIndex) => (
                  <td
                    className="max-w-80 truncate border-r border-b bg-background px-3 py-2"
                    key={cellIndex}
                    title={row[cellIndex]}
                  >
                    {row[cellIndex]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {sheets.length > 1 && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-t bg-muted/60 px-3 py-2">
          {sheets.map((item, index) => (
            <button
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-background data-[active=true]:bg-background data-[active=true]:text-foreground data-[active=true]:shadow-sm"
              data-active={activeSheet === index}
              key={item.name}
              onClick={() => setActiveSheet(index)}
              type="button"
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function parseDelimitedText(input: string, forcedDelimiter?: string) {
  const delimiter = forcedDelimiter ?? detectDelimiter(input);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];

    if (character === '"') {
      if (quoted && input[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === delimiter && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }

  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

function detectDelimiter(input: string) {
  const firstLine = input.split(/\r?\n/, 1)[0] ?? "";
  const candidates = [",", ";", "\t"];
  return candidates.toSorted((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
}

function formatCellValue(value: CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toLocaleString();
  if (typeof value !== "object") return String(value);
  if ("richText" in value) return value.richText.map((part) => part.text).join("");
  if ("text" in value) return value.text;
  if ("result" in value) return formatCellValue(value.result);
  if ("error" in value) return value.error;
  return JSON.stringify(value);
}

function columnLabel(index: number) {
  let label = "";
  let value = index + 1;
  while (value > 0) {
    value -= 1;
    label = String.fromCharCode(65 + (value % 26)) + label;
    value = Math.floor(value / 26);
  }
  return label;
}

const emptyCaptionsUrl = "data:text/vtt;charset=utf-8,WEBVTT";

function FileTypeIcon({
  file,
  className,
  style,
}: {
  file?: Pick<FileViewerFile, "name" | "type">;
  className?: string;
  style?: CSSProperties;
}) {
  if (!file) return <File className={className} style={style} />;

  const kind = getFilePreviewKind(file);
  const extension = getExtension(file.name);
  const iconProps = { className, style };

  if (kind === "image") return <FileImage {...iconProps} />;
  if (kind === "video") return <FileVideo {...iconProps} />;
  if (kind === "audio") return <FileAudio {...iconProps} />;
  if (kind === "spreadsheet" || ["xls", "xlsb", "ods"].includes(extension)) {
    return <FileSpreadsheet {...iconProps} />;
  }
  if (kind === "text" && ["js", "jsx", "ts", "tsx", "html", "css", "json"].includes(extension)) {
    return <Code2 {...iconProps} />;
  }
  if (kind === "pdf" || ["doc", "docx", "odt", "rtf"].includes(extension)) {
    return <FileText {...iconProps} />;
  }
  if (["ppt", "pptx", "odp"].includes(extension)) return <Presentation {...iconProps} />;
  if (["7z", "gz", "rar", "tar", "zip"].includes(extension)) return <Archive {...iconProps} />;
  return <File {...iconProps} />;
}

export {
  FileTypeIcon,
  FileViewer,
  formatFileSize,
  getFilePreviewKind,
  type FilePreviewKind,
  type FileSource,
  type FileViewerFile,
  type FileViewerLabels,
  type FileViewerProps,
  type FileViewerOfficePreview,
  type FileViewerRenderContext,
};
