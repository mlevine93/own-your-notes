// True only in the in-browser preview build (vite.demo.config.ts).
declare const __OYN_DEMO__: boolean;
export const DEMO: boolean = typeof __OYN_DEMO__ !== 'undefined' && __OYN_DEMO__;
