import type { ReactNode } from "react";
import { CommentBar } from "../components/reading/CommentBar.tsx";
import { CommentOfferProvider } from "../lib/comment-offer.tsx";

export function CommentSurface({ children }: { children: ReactNode }) {
  return (
    <CommentOfferProvider>
      {children}
      <CommentBar />
    </CommentOfferProvider>
  );
}
