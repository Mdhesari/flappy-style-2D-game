export function TitleEmblem() {
  return (
    <div className="flex flex-col items-center gap-3 select-none">
      <svg
        width="76"
        height="52"
        viewBox="0 0 76 52"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="drop-shadow-[0_6px_12px_rgba(20,21,38,0.55)]"
      >
        <polygon points="30,19 52,5 20,13" fill="#B93122" stroke="#141526" strokeWidth="2" strokeLinejoin="round" />
        <polygon points="70,25 32,42 10,28 36,24" fill="#FFF3DE" stroke="#141526" strokeWidth="2" strokeLinejoin="round" />
        <polygon points="70,25 34,11 10,28 36,24" fill="#F06438" stroke="#141526" strokeWidth="2" strokeLinejoin="round" />
        <polygon points="46,24 22,23 30,45" fill="#FF8C42" stroke="#141526" strokeWidth="2" strokeLinejoin="round" />
        <polygon points="72,25 56,19 58,30" fill="#FFD166" stroke="#141526" strokeWidth="1.8" strokeLinejoin="round" />
        <circle cx="51" cy="21.5" r="2.8" fill="#141526" />
        <circle cx="52" cy="20.6" r="1" fill="#FFF8EC" />
        <polyline points="10,28 3,31" stroke="#FFD166" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
      <h1
        className="font-display text-5xl sm:text-6xl font-extrabold tracking-tight text-[#fff5e2] text-center"
        style={{
          WebkitTextStroke: '3px #141526',
          paintOrder: 'stroke fill',
          textShadow: '0 6px 0 rgba(20, 21, 38, 0.72)',
        }}
      >
        Emberkite
      </h1>
    </div>
  );
}
