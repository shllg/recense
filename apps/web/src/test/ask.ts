import {
  effectiveQuestionOptions,
  LIMITS,
  NEEDS_YOU_PATH,
  offersChoice,
  type QuestionSetView,
  restoreAnswerChoices,
  type ThreadView,
} from "@recense/contract";
import { isUnsentComment } from "../lib/comments.ts";
import { answerTarget, isPickThread } from "../lib/questions.ts";

type Comment = ThreadView["comments"][number];

function fingerprint(question: QuestionSetView["questions"][number]) {
  const options = effectiveQuestionOptions(question).map(({ id, label }) => [id, label]);
  return JSON.stringify([question.prompt, question.type, options]);
}

/** In-memory question revision behind the App tests' fetch mock. */
export function askFixture() {
  const options = [
    { id: "seed", label: "Seed", recommended: true as const },
    { id: "soil", label: "Soil" },
  ];
  const set: QuestionSetView = {
    path: "round.json",
    version: 1,
    questions: [
      { id: "start", type: "yes-no", prompt: "Start planting?", open: true },
      { id: "first", type: "one", prompt: "What comes first?", open: true, options },
      { id: "both", type: "many", prompt: "What goes in the tray?", open: true, options },
      { id: "timing", type: "text", prompt: "When should we plant?", open: true },
      { id: "water", type: "yes-no", prompt: "Water now?", open: true },
    ],
  };
  const threads: ThreadView[] = [];
  const older = new Map<number, QuestionSetView>();
  const fingerprints = new Map<string, string>();
  function postPick(questionId: string, label: string, ids = ["yes"], body = "Good for planting.") {
    const question = set.questions.find((q) => q.id === questionId);
    if (!question) throw new Error("Missing test question");
    const choices = ids.map((id) => {
      const option = effectiveQuestionOptions(question).find((o) => o.id === id);
      if (!option) throw new Error("Missing test option");
      return { id, label: option.label };
    });
    const target = { kind: "question", path: set.path, questionId } as const;
    const comment: Comment & { pick: NonNullable<Comment["pick"]> } = {
      id: crypto.randomUUID(),
      author: "contributor",
      contributor: { name: "Workshop", label },
      pick: { choices },
      body,
      html: null,
      sent: false,
      sentOn: null,
    };
    fingerprints.set(comment.id, fingerprint(question));
    threads.push({
      id: crypto.randomUUID(),
      target,
      placement: { status: "placed", location: target },
      createdOn: 1,
      state: "open",
      comments: [comment],
    });
    return comment;
  }
  function view(seq: number) {
    const questionSet = older.get(seq) ?? set;
    const visible = threads.map((thread) => {
      const { target } = thread;
      if (target.kind !== "question") return thread;
      const question = questionSet.questions.find((q) => q.id === target.questionId);
      if (isPickThread(thread)) {
        const comments = thread.comments.map((comment) => {
          if (!comment.pick || (question && fingerprints.get(comment.id) === fingerprint(question))) return comment;
          const pick = { ...comment.pick, questionChanged: true as const };
          delete pick.stands;
          return { ...comment, pick };
        });
        return { ...thread, comments };
      }
      if (!question) return thread;
      const comments = thread.comments.map((comment) =>
        isUnsentComment(comment) && comment.answer && fingerprints.get(comment.id) === fingerprint(question)
          ? { ...comment, answer: restoreAnswerChoices(comment.answer, effectiveQuestionOptions(question)) }
          : comment,
      );
      return { ...thread, comments };
    });
    return { questionSet, threads: visible };
  }
  function send(revision: number, followPicks: string[] = []) {
    const decided = new Set<string>();
    for (const t of threads) {
      for (const c of t.comments) {
        if (t.target.kind === "question" && (followPicks.includes(c.id) || isUnsentComment(c)))
          decided.add(t.target.questionId);
        if (!isUnsentComment(c)) continue;
        c.sent = true;
        c.sentOn = revision;
      }
      const target = answerTarget(t);
      const question = set.questions.find((q) => q.id === target?.questionId);
      if (question && t.comments.some((c) => c.author === "user" && c.sentOn === revision)) question.open = false;
    }
    for (const { target, comments } of threads) {
      if (target.kind !== "question" || !decided.has(target.questionId)) continue;
      for (const { id, pick } of comments) {
        if (!pick) continue;
        if (followPicks.includes(id)) {
          pick.followed = true;
          pick.stands = true;
        } else delete pick.stands;
      }
    }
  }
  const writes: {
    path: string;
    method: string;
    payload: { body: string; revision: number; answer: { choices: string[] } };
  }[] = [];
  function write(path: string, method: string, body: string) {
    const payload = JSON.parse(body);
    writes.push({ path, method, payload });
    if (path.endsWith("/sends")) {
      send(payload.revision, payload.followPicks);
      return Response.json({});
    }
    let thread = threads.find((t) => path.includes(t.id) || t.comments.some((c) => path.endsWith(c.id)));
    if (thread && isPickThread(thread)) throw new Error("Cannot write an answer on a pick");
    if (method === "DELETE") {
      if (!thread) throw new Error("Missing test answer");
      const { target } = thread;
      thread.comments = thread.comments.filter((c) => !path.endsWith(c.id));
      if (!thread.comments.length) threads.splice(threads.indexOf(thread), 1);
      const question = set.questions.find((q) => target.kind === "question" && q.id === target.questionId);
      if (question) question.open = true;
      return new Response(null, { status: 204 });
    }
    if (!thread) {
      thread = {
        id: crypto.randomUUID(),
        createdOn: 1,
        target: payload.target,
        placement: { status: "placed", location: payload.target },
        state: "open",
        comments: [],
      };
      threads.push(thread);
    }
    const target = thread.target;
    if (target.kind === "review") {
      const commentId = crypto.randomUUID();
      thread.comments.push({ id: commentId, author: "user", body: payload.body, sent: false, sentOn: null });
      return Response.json({ threadId: thread.id, commentId });
    }
    const shown = older.get(payload.revision) ?? set;
    const question = shown.questions.find((q) => target.kind === "question" && q.id === target.questionId);
    if (!question) throw new Error("Missing test question");
    question.open = false;
    const offered = effectiveQuestionOptions(question);
    const selected = offered
      .filter((o) => payload.answer.choices.includes(o.id))
      .map(({ id, label }) => ({ id, label }));
    const newest = set.questions.find((q) => q.id === question.id);
    const available = newest ? effectiveQuestionOptions(newest) : offered;
    const row = target.kind === "question" && target.path === NEEDS_YOU_PATH;
    const remaining = selected.filter((choice) => offersChoice(available, choice, row));
    const choices = newest && newest.type !== "many" && remaining.length > 1 ? [] : remaining;
    const removed = selected.filter((o) => !choices.includes(o));
    const comment = {
      id: method === "PATCH" ? (path.split("/").at(-1) as string) : crypto.randomUUID(),
      author: "user" as const,
      body: payload.body,
      updatedAt: new Date(writes.length).toISOString(),
      sent: false,
      sentOn: null,
      answer: { choices, ...(removed.length && { dropped: removed }) },
    };
    fingerprints.set(comment.id, fingerprint(question));
    if (method === "PATCH") {
      const saved = thread.comments.find((c) => c.id === comment.id);
      if (!saved) throw new Error("Missing test answer");
      const dropped = saved.answer?.dropped?.filter(
        (choice) => !payload.answer.choices.includes(choice.id) && !offersChoice(offered, choice, row),
      );
      Object.assign(saved, comment);
      const room = LIMITS.questionOptions - selected.length;
      if (saved.answer && dropped?.length && room) saved.answer.dropped = [...dropped.slice(-room), ...removed];
    } else thread.comments.push(comment);
    return Response.json({ threadId: thread.id, commentId: comment.id });
  }
  return { set, threads, older, view, writes, write, postPick, send };
}
