// Placeholder landing (milestone M0). The real flow arrives in M3.
export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-4 py-12">
      <p className="text-sm font-medium text-blue-600">FairSplit</p>
      <h1 className="text-3xl font-semibold leading-tight text-navy-900">
        Split the birthday dinner by what everyone actually ordered.
      </h1>
      <ol className="space-y-3 text-gray-600">
        <li>1. Scan the receipt.</li>
        <li>2. Share one link with the group.</li>
        <li>3. Everyone taps what they had. FairSplit does the math.</li>
      </ol>
      <button
        type="button"
        disabled
        className="h-12 rounded-[10px] bg-navy-900 px-5 font-medium text-white opacity-60"
      >
        Start a birthday split (coming soon)
      </button>
    </main>
  );
}
