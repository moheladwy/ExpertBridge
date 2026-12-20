/** Measured oak elevation from the Span design library (C01, C23 and the auth panels). */
export function OakPlate({
  label = "Measured drawing of an oak bookcase",
}: {
  label?: string;
}) {
  return (
    <div className="plate">
      <svg
        role={label ? "img" : undefined}
        aria-hidden={label ? undefined : true}
        aria-label={label}
        className="art"
        viewBox="0 0 520 324"
      >
        <path d="M0 0v324M0 0h520" stroke="#82bdba" opacity=".13" />
        <path d="M21 0v324M0 21h520" stroke="#82bdba" opacity=".13" />
        <path d="M42 0v324M0 42h520" stroke="#82bdba" opacity=".13" />
        <path d="M63 0v324M0 63h520" stroke="#82bdba" opacity=".13" />
        <path d="M84 0v324M0 84h520" stroke="#82bdba" opacity=".13" />
        <path d="M105 0v324M0 105h520" stroke="#82bdba" opacity=".13" />
        <path d="M126 0v324M0 126h520" stroke="#82bdba" opacity=".13" />
        <path d="M147 0v324M0 147h520" stroke="#82bdba" opacity=".13" />
        <path d="M168 0v324M0 168h520" stroke="#82bdba" opacity=".13" />
        <path d="M189 0v324M0 189h520" stroke="#82bdba" opacity=".13" />
        <path d="M210 0v324M0 210h520" stroke="#82bdba" opacity=".13" />
        <path d="M231 0v324M0 231h520" stroke="#82bdba" opacity=".13" />
        <path d="M252 0v324M0 252h520" stroke="#82bdba" opacity=".13" />
        <path d="M273 0v324M0 273h520" stroke="#82bdba" opacity=".13" />
        <path d="M294 0v324M0 294h520" stroke="#82bdba" opacity=".13" />
        <path d="M315 0v324M0 315h520" stroke="#82bdba" opacity=".13" />
        <path d="M336 0v324M0 336h520" stroke="#82bdba" opacity=".13" />
        <path d="M357 0v324M0 357h520" stroke="#82bdba" opacity=".13" />
        <path d="M378 0v324M0 378h520" stroke="#82bdba" opacity=".13" />
        <path d="M399 0v324M0 399h520" stroke="#82bdba" opacity=".13" />
        <path d="M420 0v324M0 420h520" stroke="#82bdba" opacity=".13" />
        <path d="M441 0v324M0 441h520" stroke="#82bdba" opacity=".13" />
        <path d="M462 0v324M0 462h520" stroke="#82bdba" opacity=".13" />
        <path d="M483 0v324M0 483h520" stroke="#82bdba" opacity=".13" />
        <path d="M504 0v324M0 504h520" stroke="#82bdba" opacity=".13" />
        <path d="M525 0v324M0 525h520" stroke="#82bdba" opacity=".13" />
        <path d="M145 80l185 -32 51 24 -186 34Z" fill="#d5a663" />
        <path d="M195 106l186 -34v7l-186 34Z" fill="#ffe0a2" />
        <path d="M145 80l50 26v7l-50 -26Z" fill="#956332" />
        <path d="M180 89l156 -26m-130 36 144 -26" stroke="#b17b42" />
        <path d="M145 122l185 -32 51 24 -186 34Z" fill="#d5a663" />
        <path d="M195 148l186 -34v7l-186 34Z" fill="#ffe0a2" />
        <path d="M145 122l50 26v7l-50 -26Z" fill="#956332" />
        <path d="M180 131l156 -26m-130 36 144 -26" stroke="#b17b42" />
        <path d="M145 164l185 -32 51 24 -186 34Z" fill="#d5a663" />
        <path d="M195 190l186 -34v7l-186 34Z" fill="#ffe0a2" />
        <path d="M145 164l50 26v7l-50 -26Z" fill="#956332" />
        <path d="M180 173l156 -26m-130 36 144 -26" stroke="#b17b42" />
        <path d="M145 206l185 -32 51 24 -186 34Z" fill="#d5a663" />
        <path d="M195 232l186 -34v7l-186 34Z" fill="#ffe0a2" />
        <path d="M145 206l50 26v7l-50 -26Z" fill="#956332" />
        <path d="M180 215l156 -26m-130 36 144 -26" stroke="#b17b42" />
        <path d="M145 248l185 -32 51 24 -186 34Z" fill="#d5a663" />
        <path d="M195 274l186 -34v7l-186 34Z" fill="#ffe0a2" />
        <path d="M145 248l50 26v7l-50 -26Z" fill="#956332" />
        <path d="M180 257l156 -26m-130 36 144 -26" stroke="#b17b42" />
        <path d="M145 80v177l50 26V106Z" fill="#b47c44" />
        <path d="M330 48l51 24v175l-51 -24Z" fill="#efc785" fillOpacity=".32" />
        <path
          d="M195 106v177M381 72v175M330 48v175"
          stroke="#ffe0a2"
          strokeWidth="4"
        />
        <g fill="none" stroke="#97e0c9" strokeWidth="1.5">
          <path d="M120 80v178m-6 -178h12m-12 178h12M145 60l185 -32m-185 26v12m185 -44v12M205 301l175 -32m-175 26v12m175 -44v12" />
          <path
            strokeDasharray="4 5"
            d="M145 80V52M330 48V25M110 258h35M110 80h35M195 283v26M381 247v30"
          />
        </g>
        <g fill="#f5f8ee" fontFamily="IBM Plex Mono" fontSize="13">
          <text x="45" y="173">
            240 cm
          </text>
          <text x="217" y="29">
            90 cm
          </text>
          <text x="252" y="308">
            Solid oak
          </text>
        </g>
      </svg>
      <div className="platefoot" aria-hidden="true">
        <span>OAK / ELEVATION</span>
        <span>MAADI · 01</span>
      </div>
    </div>
  );
}

/** The ExpertBridge mark, painted with the current text colour. */
export function BrandMark() {
  return (
    <svg viewBox="0 0 1080 1080" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M956.8,432.5L1069.2,9.2L646.6,123.5L543.3,20.6L226.7,338.8l-103.5-103L10.8,659l422.6-114.2l103.2,102.8l-112.4,423.3L847,956.5l-103.5-103l316.6-318.1L956.8,432.5z M646.6,123.7L750,226.6l-316.5,318L330,441.7L646.6,123.7z M536.7,647.6l316.6-318.1l103.4,103L640.1,750.5L536.7,647.6z"
      />
    </svg>
  );
}

/** Google's multicolour G for the federated sign-in button (brand guidelines require its colours). */
export function GoogleMark() {
  return (
    <svg
      className="eb-google"
      viewBox="0 0 48 48"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}
