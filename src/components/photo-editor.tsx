import { useCallback, useRef, useState } from 'react';
import Cropper, { type Area } from 'react-easy-crop';
import { Camera, ImagePlus, RotateCw, Trash2, ZoomIn } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { Avatar, ConfirmDialog } from './common';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';

const MAX_INPUT = 10 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

async function cropToBlob(src: string, area: Area, rotation: number): Promise<Blob> {
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Could not load image'));
    i.src = src;
  });
  // Draw the rotated image onto a canvas, then cut the crop area out of it.
  const rad = (rotation * Math.PI) / 180;
  const sin = Math.abs(Math.sin(rad));
  const cos = Math.abs(Math.cos(rad));
  const bw = img.width * cos + img.height * sin;
  const bh = img.width * sin + img.height * cos;
  const stage = document.createElement('canvas');
  stage.width = bw;
  stage.height = bh;
  const sctx = stage.getContext('2d')!;
  sctx.translate(bw / 2, bh / 2);
  sctx.rotate(rad);
  sctx.drawImage(img, -img.width / 2, -img.height / 2);
  const out = document.createElement('canvas');
  const size = 512;
  out.width = size;
  out.height = size;
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(stage, area.x, area.y, area.width, area.height, 0, 0, size, size);
  const blob = await new Promise<Blob | null>((res) => out.toBlob(res, 'image/webp', 0.9));
  if (blob && blob.type === 'image/webp') return blob;
  const jpg = await new Promise<Blob | null>((res) => out.toBlob(res, 'image/jpeg', 0.9));
  if (!jpg) throw new Error('Could not process image');
  return jpg;
}

export function PhotoEditor() {
  const { user, refreshUser } = useApp();
  const [src, setSrc] = useState<string | null>(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [area, setArea] = useState<Area | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const pick = (f: File) => {
    if (!TYPES.includes(f.type)) return toast.error('Please choose a JPG, PNG or WebP image.');
    if (f.size > MAX_INPUT) return toast.error('Image is too large (max 10 MB before cropping).');
    const reader = new FileReader();
    reader.onload = () => {
      setSrc(String(reader.result));
      setZoom(1);
      setRotation(0);
      setCrop({ x: 0, y: 0 });
      setPreview(null);
    };
    reader.readAsDataURL(f);
  };
  const onComplete = useCallback((_: Area, px: Area) => setArea(px), []);

  const makePreview = async () => {
    if (!src || !area) return;
    const b = await cropToBlob(src, area, rotation);
    setPreview(URL.createObjectURL(b));
  };

  const save = async () => {
    if (!src || !area) return;
    setBusy(true);
    try {
      const blob = await cropToBlob(src, area, rotation);
      const fd = new FormData();
      fd.append('file', new File([blob], blob.type === 'image/webp' ? 'avatar.webp' : 'avatar.jpg', { type: blob.type }));
      await api('/me/profile/avatar', { form: fd });
      await refreshUser();
      toast.success('Profile photo updated');
      setSrc(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row">
      <div className="relative">
        <Avatar url={user?.avatarUrl} name={user?.displayName} size={112} />
        <button onClick={() => fileRef.current?.click()} className="gradient-bg absolute bottom-0 right-0 flex h-9 w-9 items-center justify-center rounded-full text-white shadow-lg" aria-label="Change photo">
          <Camera className="h-4 w-4" />
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { if (e.target.files?.[0]) pick(e.target.files[0]); e.target.value = ''; }} />
        <Button variant="outline" onClick={() => fileRef.current?.click()}><ImagePlus /> {user?.avatarUrl ? 'Change photo' : 'Upload photo'}</Button>
        {user?.avatarUrl && <Button variant="ghost" className="text-destructive" onClick={() => setConfirmRemove(true)}><Trash2 /> Remove photo</Button>}
        <p className="w-full text-xs text-muted-foreground">JPG, PNG or WebP. You can crop, zoom and rotate before saving.</p>
      </div>

      <Dialog open={Boolean(src)} onOpenChange={(v) => !v && setSrc(null)}>
        <DialogContent title="Crop & position your photo" description="Drag to reposition. Use the sliders to zoom and rotate." wide>
          <div className="relative h-72 w-full overflow-hidden rounded-xl bg-black sm:h-96">
            {src && (
              <Cropper image={src} crop={crop} zoom={zoom} rotation={rotation} aspect={1} cropShape="round" showGrid={false} onCropChange={setCrop} onZoomChange={setZoom} onRotationChange={setRotation} onCropComplete={onComplete} />
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-3 text-sm"><ZoomIn className="h-4 w-4" /><input type="range" min={1} max={4} step={0.05} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="flex-1 accent-[hsl(var(--primary))]" aria-label="Zoom" /></label>
            <label className="flex items-center gap-3 text-sm"><RotateCw className="h-4 w-4" /><input type="range" min={-180} max={180} step={1} value={rotation} onChange={(e) => setRotation(Number(e.target.value))} className="flex-1 accent-[hsl(var(--primary))]" aria-label="Rotate" /></label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {preview && <img src={preview} alt="Preview" className="h-16 w-16 rounded-full ring-2 ring-primary" />}
            <Button variant="outline" onClick={makePreview} disabled={!area}>Preview</Button>
            <div className="ml-auto flex gap-2">
              <Button variant="outline" onClick={() => setSrc(null)}>Cancel</Button>
              <Button onClick={save} loading={busy} disabled={!area}>Save photo</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove profile photo?"
        description="Your default avatar will be shown instead. You can upload a new photo any time."
        confirmLabel="Remove"
        onConfirm={async () => {
          await api('/me/profile/avatar', { method: 'DELETE' });
          await refreshUser();
          toast.success('Photo removed');
        }}
      />
    </div>
  );
}
