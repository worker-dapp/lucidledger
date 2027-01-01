import React, { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Building2, Search, Users } from "lucide-react";
import apiService from "../services/api";
import PageSpinner from "../components/PageSpinner";
import { jobOptionsFrom } from "../utils/jobOptions";
import { useRecruiter } from "./RecruiterContext";

const statusBadgeStyles = {
  pending: "bg-blue-100 text-blue-800",
  accepted: "bg-green-100 text-green-800",
  signed: "bg-purple-100 text-purple-800",
  rejected: "bg-red-100 text-red-800",
  declined: "bg-amber-100 text-amber-800",
  withdrawn: "bg-orange-100 text-orange-800",
  deployed: "bg-gray-100 text-gray-700",
};

const statusDisplayLabels = {
  pending: "Pending",
  accepted: "Accepted",
  signed: "Signed",
  rejected: "Rejected",
  declined: "Declined by worker",
  withdrawn: "Offer withdrawn",
  deployed: "Deployed",
};

const isPendingStatus = (status) => !status || status === "pending";
const isArchivedStatus = (status) => status === "rejected" || status === "declined" || status === "withdrawn" || status === "deployed";

const CandidatePipelineTab = () => {
  const { recruiterId, isLoading: recruiterLoading } = useRecruiter();
  const [applications, setApplications] = useState([]);
  // The chosen job is kept in the address (?job=3), so My Jobs can link to one job's candidates.
  const [searchParams, setSearchParams] = useSearchParams();
  const jobFilter = /^\d+$/.test(searchParams.get("job") || "") ? searchParams.get("job") : "";
  const setJobFilter = (id) => setSearchParams(id ? { job: id } : {}, { replace: true });
  // Someone arriving from a job's link sees all its candidates, archived ones included.
  const [statusFilter, setStatusFilter] = useState(jobFilter ? "all" : "pending");
  // null until we have them
  const [assignedJobs, setAssignedJobs] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedApplication, setSelectedApplication] = useState(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [message, setMessage] = useState("");
  const [showArchived, setShowArchived] = useState(!!jobFilter);
  const [lastSelectedId, setLastSelectedId] = useState(null);
  const [updating, setUpdating] = useState(false);
  // The filters the list on screen was loaded for. While they differ from the chosen ones, the
  // list shows a spinner; reloading after an action leaves it in place.
  const view = `${statusFilter}|${jobFilter}`;
  const [loadedView, setLoadedView] = useState(null);
  const listLoading = loadedView !== view;
  const latestFetch = useRef(0);
  // Reload with whatever filter is chosen by then, which may have changed during a slow action.
  const [reloads, setReloads] = useState(0);
  const reload = () => setReloads((n) => n + 1);
  const isPendingView = statusFilter === "pending";
  const isAllView = statusFilter === "all";

  const fetchApplications = async () => {
    if (!recruiterId) {
      setLoadedView(view);
      return;
    }

    const fetchId = ++latestFetch.current;
    setMessage("");
    try {
      const statusParam = statusFilter === "all" ? null : statusFilter;
      const jobParam = jobFilter || null;
      const response = await apiService.getApplicationsByRecruiter(statusParam, jobParam);
      if (fetchId !== latestFetch.current) return; // another filter was chosen since
      const data = response?.data || [];
      setApplications(data);
      setSelectedApplication((current) =>
        data.find((application) => application.id === current?.id) || data[0] || null);
    } catch (error) {
      if (fetchId !== latestFetch.current) return;
      if (listLoading) setApplications([]); // they belong to the previous filter
      setMessage(error.message || "Failed to load applications.");
    }
    setLoadedView(view);
  };

  useEffect(() => {
    fetchApplications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recruiterId, statusFilter, jobFilter, reloads]);

  useEffect(() => {
    if (!recruiterId) return;
    apiService
      .getAssignedJobs()
      .then((response) => setAssignedJobs(response?.data ?? []))
      .catch((error) => {
        console.error("Error fetching assigned jobs:", error);
        setAssignedJobs([]);
      });
  }, [recruiterId]);

  useEffect(() => {
    setSelectedIds(new Set());
    setSelectedApplication(null);
  }, [statusFilter, jobFilter]);

  // Every assigned job, so the chosen one is listed even when it has no candidates to show.
  const jobOptions = useMemo(
    () => jobOptionsFrom([...(assignedJobs ?? []), ...applications.map((application) => application.job)]),
    [applications, assignedJobs]
  );

  const matchingApplications = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return applications;
    return applications.filter((application) => {
      const employeeName = `${application?.employee?.first_name || ""} ${application?.employee?.last_name || ""}`.trim();
      const jobTitle = application?.job?.title || "";
      return employeeName.toLowerCase().includes(term) || jobTitle.toLowerCase().includes(term);
    });
  }, [applications, searchTerm]);

  const hideArchived = isAllView && !showArchived;
  const filteredApplications = useMemo(
    () => hideArchived
      ? matchingApplications.filter((application) => !isArchivedStatus(application.application_status))
      : matchingApplications,
    [matchingApplications, hideArchived]
  );
  const hiddenCount = matchingApplications.length - filteredApplications.length;

  useEffect(() => {
    if (!selectedApplication) {
      const fallback = lastSelectedId
        ? filteredApplications.find((application) => application.id === lastSelectedId)
        : null;
      setSelectedApplication(fallback || filteredApplications[0] || null);
      return;
    }
    const stillVisible = filteredApplications.some((application) => application.id === selectedApplication.id);
    if (!stillVisible) {
      const fallback = lastSelectedId
        ? filteredApplications.find((application) => application.id === lastSelectedId)
        : null;
      setSelectedApplication(fallback || filteredApplications[0] || null);
    }
  }, [filteredApplications, selectedApplication, lastSelectedId]);

  const toggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const allSelected = filteredApplications.length > 0 &&
    filteredApplications.every((application) => selectedIds.has(application.id));

  const handleSelectAll = () => {
    setSelectedIds(new Set(allSelected ? [] : filteredApplications.map((application) => application.id)));
  };

  const handleBulkUpdate = async (status) => {
    if (selectedIds.size === 0) {
      setMessage("Select at least one candidate.");
      return;
    }
    setMessage("");
    setUpdating(true);
    try {
      await apiService.bulkUpdateApplicationStatusAsRecruiter(Array.from(selectedIds), status);
      reload();
      setSelectedIds(new Set());
    } catch (error) {
      setMessage(error.message || "Unable to update candidates.");
    } finally {
      setUpdating(false);
    }
  };

  const formatDate = (value) => {
    if (!value) return "--";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "--";
    return date.toLocaleDateString();
  };

  if (recruiterLoading || !loadedView || (recruiterId && !assignedJobs)) {
    return (
      <PageSpinner className="py-12" />
    );
  }

  return (
    <div>
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-6">
        <div>
          <h2 className="text-2xl font-semibold text-[#0D3B66]">Candidate Pipeline</h2>
          <p className="text-sm text-gray-500">Review applicants for jobs assigned to you and move them forward.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {["all", "pending", "accepted", "signed", "rejected", "declined", "withdrawn"].map((status) => (
            <button
              key={status}
              onClick={() => setStatusFilter(status)}
              className={`px-4 py-2 rounded-full text-xs font-semibold border ${
                statusFilter === status
                  ? "border-[#EE964B] text-[#EE964B] bg-[#FFF4E6]"
                  : "border-gray-200 text-gray-500 bg-white hover:border-gray-300"
              }`}
            >
              {status === "all" ? "All Candidates" : status === "declined" ? "Declined" : status.charAt(0).toUpperCase() + status.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col lg:flex-row gap-6">
        <div className="lg:w-2/5 bg-white rounded-xl border border-gray-200">
          <div className="p-4 border-b border-gray-200 space-y-3">
            <div className="flex items-center justify-between text-sm text-gray-600">
              <Users className="h-4 w-4" />
              <span>{listLoading ? "Loading..." : `${filteredApplications.length} candidates`}</span>
              {isAllView && (
                <label className="flex items-center gap-2 text-xs text-gray-500">
                  <input
                    type="checkbox"
                    checked={showArchived}
                    onChange={(event) => setShowArchived(event.target.checked)}
                    className="rounded border-gray-300 text-[#EE964B] focus:ring-[#EE964B]"
                  />
                  View archived
                </label>
              )}
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-3 h-4 w-4 text-gray-400" />
              <input
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="Search by name or role..."
                className="w-full rounded-lg border border-gray-200 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#EE964B]"
              />
            </div>
            <select
              value={jobFilter}
              onChange={(event) => setJobFilter(event.target.value)}
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#EE964B]"
            >
              <option value="">All assigned jobs</option>
              {jobOptions.map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>

            {isPendingView && (
              <div className="flex items-center justify-between text-xs text-gray-500">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={!listLoading && allSelected}
                    disabled={listLoading || filteredApplications.length === 0}
                    onChange={handleSelectAll}
                    className="rounded border-gray-300 text-[#EE964B] focus:ring-[#EE964B]"
                  />
                  Select all
                </label>
                <span>{selectedIds.size} selected</span>
              </div>
            )}
          </div>

          <div className="max-h-[560px] overflow-y-auto divide-y divide-gray-100">
            {listLoading && <PageSpinner className="py-12" />}
            {!listLoading && filteredApplications.map((application) => {
              const employee = application.employee;
              const job = application.job;
              const status = application.application_status || "pending";
              return (
                <div
                  key={application.id}
                  onClick={() => {
                    setSelectedApplication(application);
                    setLastSelectedId(application.id);
                  }}
                  className={`p-4 cursor-pointer hover:bg-gray-50 ${
                    selectedApplication?.id === application.id ? "bg-[#FFF9F2]" : ""
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      {isPendingView && (
                        <input
                          type="checkbox"
                          checked={selectedIds.has(application.id)}
                          onChange={(event) => {
                            event.stopPropagation();
                            toggleSelect(application.id);
                          }}
                          className="mt-1 rounded border-gray-300 text-[#EE964B] focus:ring-[#EE964B]"
                        />
                      )}
                      <div>
                        <p className="font-semibold text-[#0D3B66]">
                          {employee?.first_name || "Unknown"} {employee?.last_name || ""}
                        </p>
                        <p className="text-xs text-gray-500">{employee?.email || ""}</p>
                        {employee?.phone_number && (
                          <p className="text-xs text-gray-500">{employee.phone_number}</p>
                        )}
                        <p className="text-xs text-gray-500">{job?.title || "Job role"}</p>
                        {job?.employer && (
                          <p className="text-xs text-gray-400 flex items-center gap-1 mt-0.5">
                            <Building2 className="h-3 w-3" />
                            {job.employer.company_name || job.employer.email}
                          </p>
                        )}
                      </div>
                    </div>
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${statusBadgeStyles[status] || "bg-gray-100 text-gray-600"}`}>
                      {statusDisplayLabels[status] || status}
                    </span>
                  </div>
                </div>
              );
            })}
            {!listLoading && filteredApplications.length === 0 && hiddenCount === 0 && (
              <div className="p-6 text-center text-sm text-gray-500">
                No candidates match this filter.
              </div>
            )}
            {!listLoading && hiddenCount > 0 && (
              <div className="p-6 text-center text-sm text-gray-500">
                {hiddenCount === 1 ? "1 archived candidate is" : `${hiddenCount} archived candidates are`} hidden.
                Tick &ldquo;View archived&rdquo; to see {hiddenCount === 1 ? "it" : "them"}.
              </div>
            )}
          </div>

          {isPendingView && (
            <div className="p-4 border-t border-gray-200 flex flex-col sm:flex-row gap-2">
              <button
                onClick={() => handleBulkUpdate("accepted")}
                disabled={updating || listLoading}
                className="disabled:opacity-50 flex-1 bg-green-600 text-white py-2 rounded-lg text-sm font-semibold hover:bg-green-700 transition-colors"
              >
                Accept Selected
              </button>
              <button
                onClick={() => handleBulkUpdate("rejected")}
                disabled={updating || listLoading}
                className="disabled:opacity-50 flex-1 bg-red-600 text-white py-2 rounded-lg text-sm font-semibold hover:bg-red-700 transition-colors"
              >
                Reject Selected
              </button>
            </div>
          )}
        </div>

        <div className="lg:w-3/5 bg-white rounded-xl border border-gray-200 p-6">
          <h3 className="text-lg font-semibold text-[#0D3B66] mb-4">Candidate Detail</h3>
          {!listLoading && !selectedApplication && (
            <p className="text-sm text-gray-500">Select a candidate to review details.</p>
          )}
          {!listLoading && selectedApplication && (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-sm text-gray-400">Candidate</p>
                  <p className="text-lg font-semibold text-[#0D3B66]">
                    {selectedApplication.employee?.first_name || "Unknown"} {selectedApplication.employee?.last_name || ""}
                  </p>
                  <p className="text-sm text-gray-500">{selectedApplication.employee?.email || ""}</p>
                  {selectedApplication.employee?.phone_number && (
                    <p className="text-sm text-gray-500">{selectedApplication.employee.phone_number}</p>
                  )}
                </div>
                <span className={`px-3 py-1 rounded-full text-xs font-semibold ${statusBadgeStyles[selectedApplication.application_status || "pending"] || "bg-gray-100 text-gray-600"}`}>
                  {statusDisplayLabels[selectedApplication.application_status || "pending"] || selectedApplication.application_status || "pending"}
                </span>
              </div>

              {selectedApplication.application_status === "withdrawn" && (
                <div className="bg-orange-50 border border-orange-200 rounded-lg p-3 text-sm text-orange-900 break-words">
                  <strong>Offer withdrawn by the employer on {formatDate(selectedApplication.withdrawn_at)}.</strong>{" "}
                  Reason: {selectedApplication.withdrawal_reason}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm text-gray-600">
                <div>
                  <p className="text-xs uppercase text-gray-400">Role</p>
                  <p>{selectedApplication.job?.title || "--"}</p>
                </div>
                <div>
                  <p className="text-xs uppercase text-gray-400">Employer</p>
                  <p>{selectedApplication.job?.employer?.company_name || selectedApplication.job?.employer?.email || "--"}</p>
                </div>
                <div>
                  <p className="text-xs uppercase text-gray-400">Applied On</p>
                  <p>{formatDate(selectedApplication.applied_at)}</p>
                </div>
                <div>
                  <p className="text-xs uppercase text-gray-400">Offer Sent</p>
                  <p>{formatDate(selectedApplication.offer_sent_at)}</p>
                </div>
              </div>

              {(() => {
                const emp = selectedApplication.employee;
                const location = [emp?.city, emp?.country].filter(Boolean).join(", ");
                let skills = [];
                try {
                  skills = emp?.skills ? JSON.parse(emp.skills) : [];
                } catch {
                  skills = [];
                }
                const experience = Array.isArray(emp?.work_experience) ? emp.work_experience : [];
                const hasProfile = location || skills.length > 0 || experience.length > 0;

                return hasProfile ? (
                  <div className="bg-gray-50 rounded-lg p-4 text-sm text-gray-600">
                    <p className="font-semibold text-[#0D3B66] mb-3">Worker Profile</p>
                    {location && (
                      <div className="mb-3">
                        <p className="text-xs uppercase text-gray-400 mb-1">Location</p>
                        <p>{location}</p>
                      </div>
                    )}
                    {skills.length > 0 && (
                      <div className="mb-3">
                        <p className="text-xs uppercase text-gray-400 mb-1">Skills</p>
                        <div className="flex flex-wrap gap-1">
                          {skills.map((skill, i) => (
                            <span key={i} className="px-2 py-0.5 bg-[#FFF4E6] text-[#EE964B] rounded-full text-xs font-medium">
                              {skill}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {experience.length > 0 && (
                      <div>
                        <p className="text-xs uppercase text-gray-400 mb-1">Work Experience</p>
                        <div className="space-y-1">
                          {experience.map((exp, i) => (
                            <div key={i} className="flex justify-between">
                              <span className="font-medium text-[#0D3B66]">{exp.title}</span>
                              <span className="text-xs text-gray-400">
                                {exp.startDate || ""}
                                {exp.endDate ? ` – ${exp.endDate}` : exp.startDate ? " – Present" : ""}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : null;
              })()}

              <div className="bg-gray-50 rounded-lg p-4 text-sm text-gray-600">
                <p className="font-semibold text-[#0D3B66] mb-2">Offer Terms</p>
                <p className="mb-1">
                  Position: <span className="font-medium">{selectedApplication.job?.title || "Role"}</span>
                </p>
                <p className="mb-1">
                  Compensation: {selectedApplication.job?.currency || "USDC"} {selectedApplication.job?.salary || "--"} / {selectedApplication.job?.pay_frequency || "--"}
                </p>
                {selectedApplication.job?.recruiter_fee_amount && (
                  <p className="mb-1 text-green-700">
                    Recruitment fee: {parseFloat(selectedApplication.job.recruiter_fee_amount).toLocaleString()} {selectedApplication.job.recruiter_fee_currency || "USDC"} (paid by employer — worker owes zero fees)
                  </p>
                )}
                <p className="text-xs text-gray-500">
                  Accepting a candidate here issues the offer; the employer handles contract deployment once it's signed.
                </p>
              </div>

              {isPendingStatus(selectedApplication.application_status) && (
                <p className="text-xs text-gray-500">
                  Use the bulk actions in the left panel to accept or reject pending candidates.
                </p>
              )}
            </div>
          )}
          {message && <p className="mt-4 text-sm text-amber-700">{message}</p>}
        </div>
      </div>
    </div>
  );
};

export default CandidatePipelineTab;
