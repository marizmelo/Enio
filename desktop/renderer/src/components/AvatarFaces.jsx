import { useState } from "react";
import { Check, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { chooseAvatar, listAvatarFaces } from "@/lib/avatar-assets";
import { sharedNames } from "@/lib/face/engine/pack.js";

/** The time for a face saved today, the day as well for an older one. */
function savedWhen(ms) {
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

/**
 * Which face Enio wears: the 3D head, or one of the photo faces a person
 * made, and the way into the builder where they are made.
 *
 * The list is asked for when the menu opens, never kept: a face made in the
 * builder a moment ago has to be in it. Choosing is the person's press and
 * nothing else's; the agent is told and the window reads the answer back, so
 * what is drawn is what the agent holds.
 */
export function AvatarFaces({ capability, onChanged, children = null }) {
  const [state, setState] = useState(null); // null | { faces, active, builder } | { error }

  const open = async (on) => {
    if (!on) return;
    setState(null);
    try {
      setState(await listAvatarFaces());
    } catch (err) {
      setState({ error: err.message });
    }
  };
  const choose = async (kind, face) => {
    try {
      await chooseAvatar(kind, face);
      onChanged?.();
    } catch (err) {
      console.error("[avatar]", err);
    }
  };
  const openBuilder = async () => {
    const result = await window.maple?.openFaceBuilder?.();
    if (result && !result.ok) console.error("[avatar]", result.message);
  };

  const photo = capability?.kind === "photo" ? capability.photo?.id : null;
  const builder = state?.builder ?? null;
  const twins = sharedNames(state?.faces ?? []);
  return (
    <DropdownMenu onOpenChange={open}>
      <DropdownMenuTrigger asChild>
        {children ?? (
          <Button size="icon" variant="ghost" className="size-6" aria-label="Faces" title="Faces">
            <UserRound className="size-3" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-96 w-64 overflow-y-auto">
        <DropdownMenuLabel>Enio's face</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => choose("glb")}>
          <Check className={photo ? "invisible" : undefined} />
          3D head
        </DropdownMenuItem>
        {(state?.faces ?? []).map((face) => (
          <DropdownMenuItem key={face.id} onSelect={() => choose("photo", face.id)}>
            <Check className={photo === face.id ? undefined : "invisible"} />
            <span className="truncate">{face.name}</span>
            {/* A name is one face now. Faces saved under one name before that are kept, and the hour tells those apart. */}
            {face.shipped ? (
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">comes with Enio</span>
            ) : twins.has(face.id) && face.saved ? (
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">{savedWhen(face.saved)}</span>
            ) : null}
          </DropdownMenuItem>
        ))}
        {state?.error ? <p className="px-2 py-1 text-xs text-destructive">{state.error}</p> : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!builder?.ready || !window.maple?.openFaceBuilder} onSelect={openBuilder}>
          Face builder…
        </DropdownMenuItem>
        {builder && !builder.ready ? <p className="px-2 pb-1 text-xs text-muted-foreground">{builder.missing}</p> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
