// "Hvad gør du her?" — samme sammenfoldelige forklaringsboks øverst på import-siderne (Saml ens varer, Nye varer m.fl.)
export function HelpBox({ children, title = 'Hvad gør du her?', className = '' }: { children: React.ReactNode; title?: string; className?: string }) {
  return (
    <details className={`group text-sm bg-blue-50 border border-blue-100 rounded-lg px-4 py-2 leading-relaxed ${className}`}>
      <summary className="cursor-pointer font-medium text-blue-800 list-none flex items-center gap-1.5 select-none">
        <span className="transition-transform group-open:rotate-90">▸</span> {title}
      </summary>
      <div className="text-blue-700 mt-1.5 space-y-1.5">{children}</div>
    </details>
  )
}
