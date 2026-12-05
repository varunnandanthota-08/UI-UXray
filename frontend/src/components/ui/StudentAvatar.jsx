import React, { useState } from 'react';

function isImageUrl(src) {
  return typeof src === 'string' && /^(https?:\/\/|data:image\/|\/)/i.test(src.trim());
}

export function getInitials(name) {
  if (!name || typeof name !== 'string') return 'ST';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const StudentAvatar = ({
  name = 'Student',
  src = '',
  sizeClass = 'w-8 h-8',
  textClass = 'text-[11px]',
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const validSrc = isImageUrl(src) && !imgFailed;

  if (validSrc) {
    return (
      <img
        src={src.trim()}
        alt={name}
        onError={() => setImgFailed(true)}
        className={`${sizeClass} rounded-full object-cover border border-brand-border shrink-0 ${className}`}
      />
    );
  }

  return (
    <div
      aria-label={name}
      className={`${sizeClass} rounded-full bg-brand-blue-light text-brand-blue font-bold ${textClass} flex items-center justify-center border border-brand-border shrink-0 select-none ${className}`}
    >
      {getInitials(name)}
    </div>
  );
};

export default StudentAvatar;
