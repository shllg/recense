type QuestionsModule = typeof import("../components/questions/Questions.tsx");
let loading: Promise<QuestionsModule> | undefined;

// Each lazy mount needs its own promise. React marks the previous one fulfilled
// and can retry a new, still pending lazy component synchronously if it sees it again.
export async function loadQuestions() {
  loading ??= import("../components/questions/Questions.tsx").catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}
