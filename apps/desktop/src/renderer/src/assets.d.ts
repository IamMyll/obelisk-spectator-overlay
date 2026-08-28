// Vite turns image imports into URL strings at build time (hashed asset or
// inlined data: URI). tsconfig uses `types: ["node"]`, so vite/client's
// built-in declarations aren't loaded — declare the module shape ourselves.
declare module '*.png' {
  const src: string
  export default src
}

// Game cursor files, imported `?inline` (a data: URI string): the overlay
// serves pages to OBS too, and inlining sidesteps MIME-type questions for a
// format no server table lists.
declare module '*.cur?inline' {
  const src: string
  export default src
}
