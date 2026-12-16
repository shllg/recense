import { configureBrowserValidation } from "@recense/contract/browser";

// Run before schema modules capture Zod's JIT setting in either browser entry.
configureBrowserValidation();
