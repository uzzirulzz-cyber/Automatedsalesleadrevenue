import React from 'react';
import { X } from 'lucide-react';

export const ModalFrame: React.FC<{
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ title, subtitle, onClose, children }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
    <div className="fixed inset-0 bg-black/75 backdrop-blur-sm" onClick={onClose} />
    <div className="pb-card relative z-10 w-full max-w-lg rounded-2xl p-5 shadow-2xl border border-sky-400/30">
      <div className="flex items-start justify-between gap-3 border-b border-sky-400/15 pb-3">
        <div>
          <h3 className="font-heading text-base font-bold text-white">{title}</h3>
          {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-4">{children}</div>
    </div>
  </div>
);
