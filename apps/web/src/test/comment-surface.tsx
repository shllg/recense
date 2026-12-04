import { createMemoryHistory, RouterContextProvider } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { CommentBar } from "../components/reading/CommentBar.tsx";
import { ToastProvider } from "../components/ui/Toast.tsx";
import { CommentOfferProvider } from "../lib/comment-offer.tsx";
import { createWebRouter } from "../router.tsx";

export function CommentSurface({ children }: { children: ReactNode }) {
  const [router] = useState(() => createWebRouter(createMemoryHistory({ initialEntries: ["/"] })));
  return (
    <RouterContextProvider router={router}>
      <ToastProvider>
        <CommentOfferProvider>
          {children}
          <CommentBar />
        </CommentOfferProvider>
      </ToastProvider>
    </RouterContextProvider>
  );
}
