import type { ThreadView } from "@recense/contract";
import { CommentHtml } from "../reading/BlockView.tsx";
import { OutcomeBadge } from "../status/OutcomeBadge.tsx";

export function AnswerReplies({ replies }: { replies: ThreadView["comments"] }) {
  return replies.map((reply) => (
    <div key={reply.id} className="em-card p-3">
      <div className="flex items-center gap-2 text-fg-3">
        Agent {reply.outcome && <OutcomeBadge outcome={reply.outcome} />}
      </div>
      {typeof reply.html === "string" ? <CommentHtml html={reply.html} /> : <p>{reply.body}</p>}
    </div>
  ));
}
