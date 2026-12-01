import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-8 px-4 py-12">
      <div className="space-y-4">
        <p className="text-sm font-medium text-blue-600">FairSplit</p>
        <h1 className="text-3xl font-semibold leading-tight text-navy-900">
          Split the birthday dinner by what everyone actually ordered.
        </h1>
      </div>
      <ol className="space-y-4">
        {[
          ["🧾", "Add the restaurant receipt."],
          ["🔗", "Share one link with the group."],
          ["✅", "Everyone taps what they had. FairSplit does the math, including the birthday guest's share and the cake."],
        ].map(([icon, text]) => (
          <li key={text} className="flex gap-3 text-gray-600">
            <span aria-hidden className="text-xl">{icon}</span>
            <span>{text}</span>
          </li>
        ))}
      </ol>
      <Link
        href="/new"
        className="inline-flex h-12 items-center justify-center rounded-[10px] bg-navy-900 px-5 font-medium text-white hover:bg-navy-700"
      >
        Start a birthday split
      </Link>
      <p className="text-center text-sm text-gray-600">No sign-up needed for you or your guests.</p>
    </main>
  );
}
