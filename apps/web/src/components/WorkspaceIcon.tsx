const paths = {
  search: "M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  save: "M6 3h12v18l-6-4-6 4Z",
  download: "M12 2v13m-5-5 5 5 5-5M3 15v6h18v-6",
  close: "M4 4l16 16M20 4 4 20",
  next: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  arrow: "M3 12h18m-7-7 7 7-7 7",
  filter: "M2 7h5m5 0h10M2 17h10m5 0h5M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0",
  verified_match: "m4 12 5 5L20 6",
  unverified: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v6m0-11v1",
  rejected: "M6 12h12",
  user: "M17 8a5 5 0 1 1-10 0 5 5 0 0 1 10 0M3 21a9 7 0 0 1 18 0",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}
