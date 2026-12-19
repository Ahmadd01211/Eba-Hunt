export function HuntBrand() {
  return (
    <span className="hunt-brand" style={{
      display: "inline-flex", alignItems: "center", gap: 10, color: "#192d24",
      font: '700 26px/1.2 "Segoe UI", system-ui, sans-serif', letterSpacing: "-1.45px",
    }}>
      <svg aria-hidden="true" width="29" height="29" viewBox="0 0 32 32" fill="none" stroke="#106149" strokeWidth="3.5">
        <path d="M3 13V4H12M20 4H29V13M29 19V28H20M12 28H3V19" />
        <circle cx="16" cy="16" r="5.2" fill="#106149" stroke="none" />
      </svg>
      Hunt
    </span>
  );
}
