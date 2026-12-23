import { Callout, H2, P, UL, LI, A } from "@/app/erp/components/help/HelpComponents";

export function FinanceDashboard() {
  return (
    <>
      <H2>Overview</H2>
      <P>
        The Finance tab on the dashboard (<strong>ERP → Dashboard → Finance</strong>) shows revenue, costs, and profit from
        what&apos;s entered in the ERP: projects, labor logs, materials, janitorial hours, and payroll settings. Admins,
        Project Managers, and the Business Manager can see it.
      </P>
      <Callout type="info">
        It&apos;s a management view to spot trends, not an accounting report. Expenses that aren&apos;t in the ERP, like rent,
        software, vehicles, or business taxes, aren&apos;t included, so the bookkeeping P&amp;L is still the official number.
        Data starts August 2026, when the ERP came into full use. Hover any rounded number to see the exact amount.
      </Callout>

      <H2>Picking dates</H2>
      <UL>
        <LI><strong>Since Aug 2026</strong> (or a year, once there&apos;s more than one) shows everything month by month.</LI>
        <LI>
          <strong>Custom dates</strong> shows any range, like August 1 to 7. Everything counts by its exact day. A janitorial
          contract month counts only for the days of it inside the dates (August 1 to 7 is 7/31 of August&apos;s amount),
          with the janitors&apos; hours from just those days. Salaries and offshore pay count day by day the same way.
          Days after today aren&apos;t counted. Dates before August 2026 work but are missing jobs and costs.
        </LI>
        <LI>
          <strong>Show Work done</strong> puts work in the month it was finished. <strong>Show Money in</strong> counts
          only work marked paid, in the month it was marked paid. A job marked paid before paid dates were saved
          (janitorial months before October 2026) uses its completion month instead. Its job costs move with it, so
          margins stay the same. The one exception is a project with a Schedule of Values, whose costs always count on the
          day they happened (see Costs below).
        </LI>
      </UL>

      <H2>Revenue</H2>
      <UL>
        <LI>The contract value of finished work, counted when it was finished (not when it was invoiced or paid).</LI>
        <LI>A project&apos;s original contract counts when the whole project is Complete: turnovers on the day they were marked complete, other projects on their end date.</LI>
        <LI>
          A project with a <strong>Schedule of Values</strong> counts line by line instead. Each SOV line counts on the day it
          was marked done, even while the project is still open, so a floor finished in August counts in August. In{" "}
          <strong>Show Money in</strong>, a line counts on the day it was marked paid. Lines not done yet count when the
          project is Complete, and until then they&apos;re in Future.
        </LI>
        <LI>
          Each SOV line is worth its <strong>share of the contract</strong>: a line that&apos;s 10% of the SOV total counts as
          10% of the contract value, so the lines always add up to the contract. When the SOV total and the contract value
          are more than $1,000 apart, the project is listed under <strong>missing from these numbers</strong> at the top so someone can fix
          whichever one is wrong.
        </LI>
        <LI>
          SOV dates: a line gets its done date when it&apos;s ticked off (or the work day of the labor log that finished it)
          and its paid date when it&apos;s marked paid (or the payment date from QuickBooks, or HubSpot for older invoices, when
          the payment was recorded there).
          Both can be changed on the project page: open the line&apos;s menu, click <strong>Edit</strong>, and pick the date.
        </LI>
        <LI>
          Each change order counts on its own, on the day it was completed, even while its project is still open. So a
          change order finished in August counts in August, with its own costs. One that isn&apos;t done yet counts with its
          project once the project is Complete. It counts at its price (or its estimate if no price is set). Voided and
          rejected change orders are left out. In <strong>Show Money in</strong>, a change order counts on the day it was
          marked paid (ones paid before October 2026 have no paid date, so they use their completion day).
        </LI>
        <LI>Janitorial contracts count once per billing month: that month&apos;s contract amount plus any extra charges added to it. The month in progress counts by days so far (on the 10th of a 31 day month, 10/31 of the amount), to match its labor, which only counts up to today.</LI>
        <LI>Completed projects with no contract value or no end date can&apos;t be counted. The amber <strong>missing from these numbers</strong> link at the top lists each one by name, along with SOVs that don&apos;t match their contract; click a name to open it and fix what&apos;s missing.</LI>
        <LI>A year compares against the same months of the year before. Since data starts August 2026, that first appears in August 2027.</LI>
      </UL>

      <H2>Costs</H2>
      <P>
        Costs are job costs plus overhead. <strong>Where the money went</strong> adds up to the same total, in four groups:
        Crew and subs, Office and salaries, Insurance and taxes, and Overhead from QuickBooks. Click a group to see its lines.
      </P>
      <UL>
        <LI><strong>Job costs</strong> are the same numbers as the Projects table, so a job&apos;s margin here always matches what you see there.</LI>
        <LI>
          For a project with a Schedule of Values, job costs count on the day they happened, not when the project is
          Complete: labor on its work day, materials on their used-on day, a contractor on their end date. That way a
          month&apos;s finished SOV lines sit next to that month&apos;s spending. Labor or materials typed as a total (no
          logs) have no date, so they count when the project is Complete. Work on a change order still counts with that
          change order.
        </LI>
        <LI>
          <strong>Hourly payroll</strong> is priced exactly the way Payroll pays it: each log at the rate on it. If a worker
          passes the weekly overtime hours (counting all their projects and janitorial shifts, 40 to start), each hour past
          that also costs the overtime extra (50% to start) of that week&apos;s average hourly rate. Both are under Settings,
          Payroll. It also includes labor typed on a project that has no labor logs, and hours
          added by hand on Compensation&apos;s Payroll tab (<strong>+ Add hours</strong>, for hourly work not on any project), which count as
          overhead since they aren&apos;t part of a job.
        </LI>
        <LI>
          <strong>Janitorial hours</strong> use an admin&apos;s correction if there is one, otherwise clock-in time,
          otherwise the scheduled shift, with the unpaid break (Settings, Payroll) taken off long shifts.
        </LI>
        <LI>
          <strong>Salaries</strong>: each salaried employee&apos;s yearly salary divided by 12, every month from their hire
          date while they&apos;re Active. Their time on jobs costs yearly pay divided by 2,080 inside job costs, and that
          part isn&apos;t counted twice.
        </LI>
        <LI><strong>Offshore</strong>: each offshore employee&apos;s monthly rate from their hire date, plus any month marked paid in Offshore Payroll.</LI>
        <LI>Pay comes from each person&apos;s pay history, so a raise or a switch between hourly and salary only counts from the day it started. Someone marked Inactive counts up to the day their status changed. For the month in progress, salaries and offshore pay only count up to today, like its revenue.</LI>
        <LI><strong>Commission</strong>: commission payouts, when they were marked paid. <strong>Reimbursements</strong>: on the date of the expense.</LI>
        <LI><strong>Contractors</strong>: the cost on each contractor assignment. <strong>Materials and travel</strong>: every material log plus travel typed on the project.</LI>
        <LI>
          <strong>Insurance</strong>: each policy&apos;s premium from <strong>Insurance &amp; COIs</strong>, spread evenly over the
          days of its term (a $12,000 yearly policy is about $1,000 a month). An audit bill or refund counts in full on its
          date. A cancelled policy stops on its cancel date. Earlier terms are kept when a policy renews, so past months
          don&apos;t change. Active policies with no premium are listed under <strong>missing from these numbers</strong> at the top.
        </LI>
        <LI>
          <strong>Payroll taxes</strong>: what Sueep pays on top of employees&apos; pay (Social Security, Medicare, federal
          and PA unemployment), worked out the same way as the Employer Tax column on Payroll and spread over each pay
          period&apos;s days. Contractors and offshore workers have none. Rates are under Settings, Payroll tab, Employer tax rates (also Payroll, gear icon).
        </LI>
        <LI>
          <strong>Health insurance</strong>: Sueep&apos;s share of each person&apos;s health plan premium, spread over the
          days of each month. Set under Settings, Payroll tab, Health insurance (also Payroll, gear icon).
        </LI>
        <LI>
          <strong>Overhead from QuickBooks</strong> (rent, vehicles, office and software, supplies not on jobs, marketing,
          fees and so on): read from QuickBooks every night. Costs the ERP already counts (payroll, insurance,
          contractors) are skipped there, so nothing is counted twice.
        </LI>
        <LI>
          <strong>Estimates</strong>: for the month in progress, QuickBooks overhead is the average of the last 3
          finished months. The page says <strong>Estimate</strong> and the By month chart marks the month with{" "}
          <strong>~</strong>. Once the month is over, whatever is in QuickBooks for it counts as the real numbers, so
          costs the bookkeeper enters later show up the next morning.
        </LI>
      </UL>

      <P>
        Under the costs there&apos;s a <strong>Meta ads</strong> note: Facebook and Instagram ad spend for the same dates. It&apos;s
        for reference only. QuickBooks already has those card charges inside Marketing (or Recruiting), so it&apos;s never
        added again. <strong>By campaign</strong> opens the <A href="/erp/help/finance/ad-spend">Ad spend</A> page.
      </P>

      <H2>Compare with QuickBooks</H2>
      <P>
        <strong>Compare with QuickBooks</strong> (top right) shows each finished month&apos;s money in and costs next to
        QuickBooks&apos;, with a few plain sentences on why they differ: timing, deposits recorded straight as income, pay
        landing on payday, or QuickBooks not finished for the month yet. It only explains; nothing there changes either
        side.
      </P>

      <H2>Net profit</H2>
      <UL>
        <LI>Revenue minus costs. Margin is net profit divided by revenue. Hover Costs to see gross profit (revenue minus job costs only).</LI>
        <LI>In <strong>Show Money in</strong> it&apos;s labeled <strong>Net profit (paid work only)</strong>: revenue only counts paid work, but salaries and other overhead count in full, so it runs low until customers pay. Use Work done to judge how profitable the work is.</LI>
        <LI>Overhead is steady every month but revenue isn&apos;t, so a single month can go negative even when the year is fine.</LI>
      </UL>

      <H2>Billed vs paid</H2>
      <UL>
        <LI>Work finished in the selected dates, split by its billing status today: <strong>Paid</strong>, <strong>Billed, waiting</strong> (invoiced, not paid yet), and <strong>Done, not billed</strong>. This always uses the completion date, even when counting by Paid.</LI>
        <LI>Click <strong>Paid</strong>, <strong>Billed, waiting</strong> or <strong>Done, not billed</strong> to see the jobs behind that number, biggest first, with what was counted (the contract, SOV lines, change orders or contract months). The list adds up to the number. Click a job to open it; the link at the bottom goes to Project Billing or Invoices.</LI>
        <LI><strong>Future</strong> is the contract value of projects that are Active, Upcoming, or On Hold right now: sold, not finished yet. It includes change orders on those projects that aren&apos;t done yet. It doesn&apos;t change with the dates picked.</LI>
        <LI><strong>Needs review</strong> (in amber under Future) is the part of Future that looks finished or stale: the end date has passed, an Upcoming project&apos;s start date has passed, or an Active project has had no work logged in 60+ days. Those projects are listed under Needs review at the bottom of the Future revenue tab. Updating their status fixes both numbers.</LI>
      </UL>

      <H2>Revenue by category</H2>
      <UL>
        <LI>Post-construction is commercial cleaning and painting. Turnovers are janitorial turnover units. Janitorial contracts are counted by contract month.</LI>
        <LI>
          Each bar is split into the <strong>original contract</strong> (blue) and <strong>change orders</strong> (orange),
          with the two amounts written underneath. Change orders count on their own completion day (see Revenue above).
        </LI>
        <LI>
          Each category shows its <strong>margin</strong>: profit divided by revenue for all of its work in the dates added
          together, so bigger jobs count for more. Change orders get their own margin, worked out from their own revenue and
          job costs, so they don&apos;t raise or lower the contract margin. A margin in red lost money. Hover a margin for the
          profit in dollars.
        </LI>
        <LI>
          Work marked <strong>Voided</strong> on Billing counts as $0 revenue, but its costs still count, so it lowers the
          margin. In the job list it shows as &quot;voided&quot;.
        </LI>
        <LI>
          Click the <strong>i</strong> next to a category&apos;s amount to see the jobs behind it, biggest first, with what
          was counted for each (its contract, how many SOV lines, how many change orders). A job with spending but no
          finished work in the dates shows as &quot;costs only&quot;. Click a job to open it.
        </LI>
        <LI>Hover a category name for its job count, job costs, and margin. Post-construction, Turnovers, and Janitorial contracts always show, even at $0. Under Janitorial contracts, the number of Active contracts and their monthly rates added together (hover for the yearly amount), plus the start date while none has started yet.</LI>
      </UL>

      <H2>Commission</H2>
      <UL>
        <LI>Uses the same rules as the Commission tab on Compensation, so the two always match.</LI>
        <LI><strong>Earned (these dates)</strong>: commission that became due in the selected dates. A deal is due once it and all its change orders are paid, and a janitorial contract month once that month is paid.</LI>
        <LI><strong>Paid (these dates)</strong>: commission marked paid in the selected dates. This is the Commission line in Where the money went (under Office and salaries).</LI>
        <LI><strong>Owed (all time)</strong>: everything earned but not marked paid yet, from any date. It doesn&apos;t change with the dates picked, so it can be more than Earned (for example, commission from July still unpaid while viewing August on).</LI>
        <LI>Every employee marked Eligible for commission appears in the by-person report, including people with no activity in the selected dates.</LI>
        <LI>A deal or janitorial contract with no salesperson earns no commission (for example, one the owner sold himself).</LI>
      </UL>

      <H2>Jobs</H2>
      <UL>
        <LI><strong>Most profitable</strong> is ranked by profit in dollars, <strong>Lowest margin</strong> by margin percentage. Both only include work in the selected dates. They show the top 5; click <strong>See all</strong> for every job.</LI>
        <LI><strong>Future revenue</strong> lists every project that&apos;s In progress, Upcoming, or On hold, biggest first, including change orders that aren&apos;t done yet. Its total matches Future in Billed vs paid.</LI>
        <LI>A project can show up more than once in the job lists when its contract and change orders were counted in different months.</LI>
      </UL>
    </>
  );
}
