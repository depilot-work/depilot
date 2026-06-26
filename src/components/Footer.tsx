import { ENVELOP_URL } from "@config/app";

export function Footer() {
  return (
    <footer className="mt-10 border-t border-border px-4 py-5 text-center text-xs text-muted">
      Powered by{" "}
      <a href={ENVELOP_URL} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
        Envelop
      </a>
    </footer>
  );
}
