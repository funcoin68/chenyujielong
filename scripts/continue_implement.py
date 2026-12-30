"""Stage-5 bounded-budget continuation dispatcher (bug #50).

When stage5-implement's soft watchdog cuts the agent at the 40-minute budget,
the workflow preserves partial work on agent/<ticket> and calls this script:

  round < 2   -> dispatch stage5-implement with round+1: a FRESH budget; the
                 bug-#21 resume path continues from the preserved branch.
  round >= 2  -> three budgets spent without a complete, verifying result:
                 Jira comment + "Needs human refinement" transition. A human
                 decides — the pipeline stops spending.

Env: TICKET, PROPOSAL_COMMENT_ID, ROUND, DISPATCH_TOKEN, GH_TOKEN,
JIRA_BASE_URL, JIRA_USER_EMAIL, JIRA_TOKEN, GITHUB_REPOSITORY.
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _pipeline_lib import dispatch, jira, jira_adf
from post_proposal import transition

MAX_ROUND = 2   # rounds 0,1,2 = three budgets total — matches the PDF's 3-round cap

def main():
    ticket = os.environ["TICKET"]
    rnd = int(os.environ.get("ROUND", "0"))
    if rnd >= MAX_ROUND:
        jira("POST", f"/issue/{ticket}/comment", {"body": jira_adf(
            f"Implementation exhausted three stage-5 budgets (rounds 0-2) without a "
            f"complete, verifying result. Partial work is preserved on branch "
            f"agent/{ticket}. Handing to a human for refinement.")})
        ok = transition(ticket, "Needs human refinement")
        print(f"round {rnd}: budgets exhausted — Needs human refinement"
              + ("" if ok else " (transition name not found — comment posted, fix the workflow name)"))
    else:
        dispatch("stage5-implement.yml", {
            "ticket_key": ticket,
            "proposal_comment_id": os.environ["PROPOSAL_COMMENT_ID"],
            "round": str(rnd + 1)})
        print(f"round {rnd}: budget exhausted — dispatched continuation round {rnd + 1} (fresh 40m budget)")

if __name__ == "__main__":
    main()
