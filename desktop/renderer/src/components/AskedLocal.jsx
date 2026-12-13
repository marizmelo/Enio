import { useState } from "react";
import { FileText } from "lucide-react";
import { SendToAi } from "@/components/SendToAi";
import { fetchHandoffAnswer } from "@/lib/handoffs";
import { renderMarkdownish } from "@/lib/markdown";

/**
 * What came of asking an AI the person has installed (Claude Code) from
 * the arrow under a reply. The agent wrote the conversation up as a file
 * and the same press started the run; this shows the file, the run, and
 * the answer when it is in.
 *
 * The answer is drawn here and is not put into the conversation: it is a
 * file's text from another AI, and the thread is what Enio's own model
 * reads on its next turn. The person can read it, open it, and say what
 * they want done with it.
 */
export function AskedLocal({ asked, onOpenArtifact }) {
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState("");

  const read = async (run) => {
    try {
      setAnswer(await fetchHandoffAnswer(run.id));
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  return (
    <div className="flex flex-col gap-1.5" data-testid="asked-local">
      <p className="max-w-[85%] text-xs text-muted-foreground">
        Asked {asked.agent.name} through its app on this computer, with this conversation written up as a file. It can
        answer; it cannot do anything here.
      </p>
      <button
        type="button"
        onClick={() => onOpenArtifact?.(asked.path)}
        title="Open what was sent"
        className="inline-flex max-w-[85%] items-center gap-1.5 self-start rounded-md border bg-muted/30 px-2 py-1 text-left font-mono text-[11px] hover:bg-muted"
      >
        <FileText className="size-3.5 shrink-0" />
        <span className="break-all">{asked.path}</span>
      </button>
      <SendToAi path={asked.path} initialRun={asked.run} onOpenArtifact={onOpenArtifact} onDone={read} />
      {answer && (
        <div className="flex max-w-[85%] flex-col gap-1" data-testid="asked-local-answer">
          <span className="text-[11px] text-muted-foreground">{asked.agent.name} answered:</span>
          {/* Drawn as a reply is: the same renderer, which escapes what it is given. */}
          <div
            className="rounded-lg bg-muted px-3.5 py-2.5 text-sm leading-relaxed text-foreground"
            dangerouslySetInnerHTML={{ __html: renderMarkdownish(answer.text ?? "") }}
          />
        </div>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
