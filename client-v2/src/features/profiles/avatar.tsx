"use client";
import Image from "next/image";
import { useState } from "react";

/**
 * Profile photo with an initials fallback when there is no approved photo or it fails to load.
 * The photo is decorative: the person's name is always rendered next to it.
 */
export function Avatar({
  photo,
  initials,
  size = 40,
  className = "avatar",
}: {
  photo: string | null;
  initials: string;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const show = photo && failed !== photo;
  return (
    <span
      className={className}
      aria-hidden="true"
      data-photo={show ? "" : undefined}
    >
      {show ? (
        <Image
          src={photo}
          alt=""
          width={size}
          height={size}
          unoptimized
          referrerPolicy="no-referrer"
          className="eb-avatar-photo"
          // An error can fire before hydration attaches onError; check the element once mounted.
          ref={(img) => {
            if (img?.complete && img.naturalWidth === 0) setFailed(photo);
          }}
          onError={() => {
            setFailed(photo);
          }}
        />
      ) : (
        initials || "?"
      )}
    </span>
  );
}
