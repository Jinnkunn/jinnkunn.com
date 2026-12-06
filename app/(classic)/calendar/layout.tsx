// calendar.css (~27 KB) only styles `/calendar` and `/calendar/[id]`, so it is
// scoped to this segment instead of the classic layout, which loaded it as a
// render-blocking stylesheet on every public page. Its rules are all under
// `.public-calendar*` / `.page__calendar`, so loading it after the classic
// layout's sheets does not change which rule wins anywhere.
import "../calendar.css";

export default function CalendarLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
