import { useCallback, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  ImagePlus,
  Loader2,
  UploadCloud,
} from 'lucide-react';
import { JiraDropdown } from './JiraDropdown';
import type { DropdownOption } from './JiraDropdown';
import type { JiraTicket } from '../types';

interface CompressedImagePayload {
  fileName: string;
  mimeType: string;
  base64Data: string;
  byteLength: number;
  compressed: boolean;
}

interface ImageUploadPanelProps {
  tickets: JiraTicket[];
  targetIssueKey: string;
  onChangeTargetIssueKey: (nextKey: string) => void;
  onUpload: (payload: {
    issueKey: string;
    fileName: string;
    mimeType: string;
    base64Data: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onCancel: () => void;
}

const MAX_CANVAS_DIMENSION = 1280;
const JPEG_QUALITY = 0.82;
const RAW_FALLBACK_MAX_BYTES = Math.floor(2.5 * 1024 * 1024);
const FINAL_PAYLOAD_MAX_BYTES = Math.floor(3.5 * 1024 * 1024);

function toJpegFileName(originalName: string): string {
  const clean = (originalName || 'voxops-photo').trim();
  const base = clean.replace(/\.[^.]+$/, '') || 'voxops-photo';
  return `${base}.jpg`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read file as base64 data.'));
      }
    };
    reader.onerror = () => reject(new Error('File reading failed.'));
    reader.readAsDataURL(file);
  });
}

function estimateDecodedBase64Bytes(base64: string): number {
  const clean = base64.replace(/=+$/, '');
  return Math.floor((clean.length * 3) / 4);
}

/**
 * Resizes and compresses a user-selected or camera-captured image on an offscreen HTML5
 * `<canvas>` (max 1280px longest edge, JPEG quality 0.82). Uses `createImageBitmap(file)`
 * first so zero `blob:` / `data:` URLs are needed in the DOM (100% Forge CSP-safe).
 * Falls back cleanly to raw FileReader base64 if <= 2.5 MB.
 */
async function prepareImageForUpload(file: File): Promise<CompressedImagePayload> {
  // Attempt 1: CSP-safe offscreen createImageBitmap + HTML5 <canvas> compression
  if (typeof window !== 'undefined' && typeof window.createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await window.createImageBitmap(file);
      const srcW = bitmap.width;
      const srcH = bitmap.height;
      if (srcW > 0 && srcH > 0) {
        const scale = Math.min(1, MAX_CANVAS_DIMENSION / Math.max(srcW, srcH));
        const targetW = Math.max(1, Math.round(srcW * scale));
        const targetH = Math.max(1, Math.round(srcH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          // Fill white background so transparent PNGs compress cleanly to JPEG
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, targetW, targetH);
          ctx.drawImage(bitmap, 0, 0, targetW, targetH);

          const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
          const base64Data = dataUrl.replace(/^data:image\/jpeg;base64,/i, '');
          const byteLength = estimateDecodedBase64Bytes(base64Data);

          if (base64Data && byteLength > 0 && byteLength <= FINAL_PAYLOAD_MAX_BYTES) {
            return {
              fileName: toJpegFileName(file.name),
              mimeType: 'image/jpeg',
              base64Data,
              byteLength,
              compressed: true,
            };
          }
        }
      }
    } catch {
      // Fall through cleanly to FileReader fallback below
    } finally {
      try {
        bitmap?.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  // Fallback: Raw FileReader base64 if file size <= 2.5 MB
  if (file.size > RAW_FALLBACK_MAX_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    throw new Error(
      `This photo (${sizeMb} MB) could not be compressed in-browser and exceeds the 2.5 MB fallback limit. Please pick a smaller JPEG or PNG image.`
    );
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const commaIndex = rawDataUrl.indexOf(',');
  const base64Data = commaIndex >= 0 ? rawDataUrl.slice(commaIndex + 1) : rawDataUrl;
  const byteLength = estimateDecodedBase64Bytes(base64Data);

  return {
    fileName: file.name || `voxops-photo-${Date.now().toString(36)}.jpg`,
    mimeType: file.type && file.type.startsWith('image/') ? file.type : 'image/jpeg',
    base64Data,
    byteLength,
    compressed: false,
  };
}

function formatKilobytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${Math.round(kb)} KB`;
  }
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function ImageUploadPanel({
  tickets,
  targetIssueKey,
  onChangeTargetIssueKey,
  onUpload,
  onCancel,
}: ImageUploadPanelProps) {
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const cameraPickerRef = useRef<HTMLInputElement | null>(null);

  const ticketOptions = useMemo<DropdownOption[]>(() => {
    const list = tickets.map((t) => ({
      value: t.key,
      label: t.summary,
      badge: t.key,
      subtitle: `${t.status} · ${t.priority}`,
    }));
    // Preserve explicit spoken issueKey even if it is not currently in the filtered list
    if (targetIssueKey && !list.some((opt) => opt.value === targetIssueKey)) {
      list.unshift({
        value: targetIssueKey,
        label: 'Selected Jira Issue',
        badge: targetIssueKey,
        subtitle: 'Spoken target ticket',
      });
    }
    return list;
  }, [targetIssueKey, tickets]);

  const activeTicket = useMemo(
    () => tickets.find((t) => t.key === targetIssueKey) || null,
    [targetIssueKey, tickets]
  );

  const processSelectedFile = useCallback(
    async (file: File | null | undefined) => {
      if (!file || uploading) {
        return;
      }

      if (!targetIssueKey) {
        setErrorMessage('Select a target Jira ticket above before uploading a photo.');
        return;
      }

      if (file.type && !file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name)) {
        setErrorMessage('Please choose an image file (JPEG, PNG, WebP, or camera photo).');
        return;
      }

      setErrorMessage('');
      setUploading(true);
      setStatusNote(`Optimizing ${file.name || 'photo'}...`);

      try {
        const prepared = await prepareImageForUpload(file);
        setStatusNote(
          `Uploading to ${targetIssueKey} (${formatKilobytes(prepared.byteLength)}${prepared.compressed ? ' optimized' : ''})...`
        );

        const result = await onUpload({
          issueKey: targetIssueKey,
          fileName: prepared.fileName,
          mimeType: prepared.mimeType,
          base64Data: prepared.base64Data,
        });

        if (!result.ok) {
          setErrorMessage(result.error || `Could not attach photo to ${targetIssueKey}.`);
          setUploading(false);
          setStatusNote('');
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setErrorMessage(message || 'Could not process the selected image.');
        setUploading(false);
        setStatusNote('');
      }
    },
    [onUpload, targetIssueKey, uploading]
  );

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      void processSelectedFile(file);
    },
    [processSelectedFile]
  );

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!uploading) {
      setDragging(true);
    }
  }, [uploading]);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setDragging(false);
      const file = event.dataTransfer.files?.[0];
      void processSelectedFile(file);
    },
    [processSelectedFile]
  );

  return (
    <div className="vox-card-enter flex flex-col gap-3.5 py-2">
      {/* Header Row: Target Ticket + Back to Voice */}
      <div className="vox-divider flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="vox-btn-brand-soft flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
            <Camera className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="vox-text truncate text-sm font-bold">
              Attach Photo to {targetIssueKey || 'Jira Ticket'}
            </h2>
            <p className="vox-text-muted text-[11px]">
              Auto-compressed to 1280px JPEG for instant Jira upload
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onCancel}
          disabled={uploading}
          className="vox-btn-secondary inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-45"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Voice
        </button>
      </div>

      {/* Target Ticket Selector Dropdown */}
      <div className="vox-subtle-box flex flex-col gap-2 rounded-lg p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="vox-text-muted text-[11px] font-bold tracking-wider uppercase">
            Target Work Item
          </span>
          {ticketOptions.length > 0 && (
            <JiraDropdown
              ariaLabel="Switch target Jira ticket for photo attachment"
              value={targetIssueKey}
              options={ticketOptions}
              searchable={ticketOptions.length > 5}
              searchPlaceholder="Find ticket..."
              align="right"
              compact
              triggerMaxWidthClass="max-w-[180px] sm:max-w-[240px]"
              menuWidthClass="w-72"
              onChange={(nextKey) => {
                setErrorMessage('');
                onChangeTargetIssueKey(nextKey);
              }}
            />
          )}
        </div>

        {activeTicket ? (
          <p className="vox-text-secondary truncate text-xs">
            <span className="vox-lozenge-brand mr-1.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold">
              {activeTicket.key}
            </span>
            {activeTicket.summary}
          </p>
        ) : targetIssueKey ? (
          <p className="vox-text-secondary text-xs">
            Uploading directly to{' '}
            <span className="vox-lozenge-brand rounded px-1.5 py-0.5 font-mono text-[10px] font-bold">
              {targetIssueKey}
            </span>
          </p>
        ) : (
          <p className="vox-text-muted text-xs">
            No open tickets loaded yet. Refresh your queue or create a ticket first.
          </p>
        )}
      </div>

      {/* Hidden Native File & Mobile Rear-Camera Inputs */}
      <input
        ref={filePickerRef}
        type="file"
        accept="image/*"
        onChange={handleInputChange}
        className="hidden"
        aria-hidden="true"
      />
      <input
        ref={cameraPickerRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleInputChange}
        className="hidden"
        aria-hidden="true"
      />

      {/* Uploading State OR Interactive Drag-and-Drop + Action Buttons */}
      {uploading ? (
        <div className="vox-subtle-box flex flex-col items-center justify-center rounded-xl border-dashed px-5 py-10 text-center">
          <div className="vox-btn-brand-soft flex h-12 w-12 items-center justify-center rounded-full">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
          <p className="vox-text mt-3 text-sm font-bold">
            Uploading to {targetIssueKey}...
          </p>
          <p className="vox-text-muted mt-1 text-xs">{statusNote}</p>
        </div>
      ) : (
        <>
          <div
            role="button"
            tabIndex={0}
            onClick={() => filePickerRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                filePickerRef.current?.click();
              }
            }}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-5 py-7 text-center transition ${
              dragging ? 'vox-btn-brand-soft' : 'vox-subtle-box'
            }`}
          >
            <div className="vox-btn-brand-soft flex h-11 w-11 items-center justify-center rounded-full">
              <UploadCloud className="h-5 w-5" />
            </div>
            <p className="vox-text mt-2.5 text-xs font-bold sm:text-sm">
              {dragging ? 'Drop photo to upload now' : 'Drag & drop a field photo here'}
            </p>
            <p className="vox-text-muted mt-1 text-[11px]">
              JPEG, PNG, or WebP · Compressed automatically before attaching to Jira
            </p>
          </div>

          {/* Primary Action Buttons: Choose Image + Mobile Take Photo */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={!targetIssueKey}
              onClick={() => filePickerRef.current?.click()}
              className="vox-btn-secondary inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg px-3.5 py-2.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
            >
              <ImagePlus className="h-4 w-4" />
              Choose Image
            </button>

            <button
              type="button"
              disabled={!targetIssueKey}
              onClick={() => cameraPickerRef.current?.click()}
              className="vox-btn-primary inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg px-3.5 py-2.5 text-xs font-semibold shadow-sm transition disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Camera className="h-4 w-4" />
              Take Photo
            </button>
          </div>
        </>
      )}

      {/* Validation / Upload Error Feedback */}
      {errorMessage && (
        <div
          role="alert"
          className="vox-lozenge-danger flex items-start gap-2 rounded-lg px-3 py-2 text-xs font-medium"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Subtle Footer Cancel Link */}
      <div className="flex items-center justify-between pt-1 text-[11px]">
        <span className="vox-text-muted inline-flex items-center gap-1">
          <CheckCircle2 className="h-3.5 w-3.5 text-[#216E4E]" />
          Attaches directly via Jira REST API
        </span>
        <button
          type="button"
          onClick={onCancel}
          disabled={uploading}
          className="vox-text-secondary cursor-pointer font-semibold underline-offset-2 hover:underline disabled:opacity-40"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
