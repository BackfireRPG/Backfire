// Vite's "?url" imports give the address of a bundled file.
declare module '*?url' {
  const url: string;
  export default url;
}

// Stylesheets are imported for their side effect; Vite bundles them.
declare module '*.css';
