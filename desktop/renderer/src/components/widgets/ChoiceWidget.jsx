import { useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * A question Enio asked, with its answers as buttons.
 *
 * A button sends its answer as an ordinary message from the person, the
 * way "Try again" on a plan does (enio:resend): the answer is then in the
 * thread in words, the agent keeps nothing between the two turns, and
 * typing the answer does the same thing as pressing it. The reply above
 * the card already says both answers, so a client that cannot draw this
 * loses nothing.
 */
export function ChoiceWidget({ question, options = [], sessionId = null }) {
  const [chosen, setChosen] = useState(null);
  const choose = (option) => {
    if (chosen) return;
    setChosen(option.label);
    window.dispatchEvent(new CustomEvent("enio:resend", { detail: { sessionId, text: option.send } }));
  };
  return (
    <div className="mt-2 max-w-xl rounded-lg border bg-background px-3 py-2.5" data-testid="choice">
      <p className="text-sm font-medium">{question}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((option) => (
          <Button
            key={option.label}
            size="sm"
            variant={chosen === option.label ? "default" : "outline"}
            className="h-auto flex-col items-start gap-0 px-3 py-1.5 text-left"
            disabled={Boolean(chosen) && chosen !== option.label}
            onClick={() => choose(option)}
          >
            <span>{option.label}</span>
            {option.detail && <span className="text-[11px] font-normal opacity-70">{option.detail}</span>}
          </Button>
        ))}
      </div>
    </div>
  );
}
