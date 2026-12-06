'use client'

export function PrintButton({ label = 'Udskriv' }: { label?: string }) {
  return (
    <button onClick={() => window.print()}
      className="px-4 py-2 rounded-md bg-gray-900 text-white text-sm font-medium hover:bg-gray-700">
      🖨 {label}
    </button>
  )
}
