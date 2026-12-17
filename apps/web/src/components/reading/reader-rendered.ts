import { createContext } from "react";

export const ReaderRendered = createContext<(() => void) | null>(null);
