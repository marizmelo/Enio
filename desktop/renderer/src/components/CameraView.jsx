import { useEffect, useRef, useSyncExternalStore } from "react";
import { Loader2, X } from "lucide-react";
import { cameraState, cameraStream, closeCamera, subscribeCamera } from "@/lib/camera";

/** The camera's state, as the one store in lib/camera.js holds it. */
export function useCamera() {
  return useSyncExternalStore(subscribeCamera, cameraState, cameraState);
}

/** What the self-view says under the picture: what Enio makes of it. */
function caption(camera) {
  if (camera.sees === "starting") return "Starting the vision model…";
  if (camera.sees === "text") return "Enio reads only the text in the picture";
  if (camera.sees === "nothing") return "Enio cannot read the picture";
  if (camera.sees === "pictures") return "Enio sees a picture with each message";
  // Until the agent has said what a picture is read as, claim nothing.
  return "The camera is on";
}

/**
 * The self-view: what the camera shows, for as long as it is on.
 *
 * It is the thing on screen that says the camera is open and the way to
 * close it, so it is drawn whenever the camera is on and wherever the
 * message box is. Mirrored, as a video call shows you to yourself; the
 * picture that is sent is not (lib/camera.js).
 */
export function CameraView() {
  const camera = useCamera();
  const video = useRef(null);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    el.srcObject = camera.on ? cameraStream() : null;
    if (camera.on) el.play?.().catch(() => {});
    return () => {
      el.srcObject = null;
    };
  }, [camera.on]);

  if (!camera.on && !camera.opening) return null;

  return (
    <div
      className="absolute bottom-full right-3 z-10 mb-2 w-28 overflow-hidden rounded-lg border bg-background shadow-md sm:w-44"
      data-testid="camera-view"
    >
      <div className="relative aspect-video bg-muted">
        <video ref={video} muted playsInline className="size-full -scale-x-100 object-cover" aria-label="Your camera" />
        {camera.opening && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        )}
        <button
          type="button"
          onClick={() => closeCamera()}
          aria-label="Turn the camera off"
          title="Turn the camera off"
          className="absolute right-1 top-1 flex size-6 items-center justify-center rounded-full bg-background/80 text-foreground hover:bg-background"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <p className="px-2 py-1 text-[11px] leading-snug text-muted-foreground" title={camera.why ?? undefined} role="status">
        {caption(camera)}
      </p>
    </div>
  );
}
