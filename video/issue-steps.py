#!/usr/bin/env python3
"""Prints the six finished steps of one issue from a night's journal, one line each, times in UTC+8.

Usage: python3 issue-steps.py ../runs/2026-12-22-night-1/run.jsonl 22 > capture/night-1-issue-22.txt
"""
import datetime
import json
import sys

ZONE = datetime.timezone(datetime.timedelta(hours=8))
SAYS = {
    "brief": lambda r: f"{r['words']} words for the Fixer",
    "pin": lambda r: f"test written, Tirion {r['sessionId']}",
    "fix": lambda r: f"{r['changedLines']} changed lines, Tirion {r['sessionId']}",
    "verify": lambda r: f"{r['testRuns']} full test runs, gate {r['gate']} on {r['headSha'][:12]}",
    "merge": lambda r: f"pull request {r['pullRequest']} merged as {r['mergeSha'][:12]}",
    "record": lambda r: f"SonarQube: issue {r['resolution']}, {r['openIssues']} still open",
}


def main():
    path, pull_request = sys.argv[1], int(sys.argv[2])
    with open(path, encoding="utf-8") as lines:
        rows = [json.loads(line) for line in lines]
    receipt = next(r for r in rows if r["event"] == "gate.receipt" and r["data"]["pullRequest"] == pull_request)
    for row in rows:
        data = row["data"]
        if row["event"] == "step.finished" and data.get("label") == receipt["data"]["label"]:
            at = datetime.datetime.fromisoformat(row["t"].replace("Z", "+00:00")).astimezone(ZONE)
            print(f"{at:%H:%M:%S}  {row['actor']:<11} step {data['number']} of {data['of']}  {data['step']:<7} {SAYS[data['step']](data['result'])}")


if __name__ == "__main__":
    main()
