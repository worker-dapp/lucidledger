import React, { useState, useEffect, useRef } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import EmployeeNavbar from "../components/EmployeeNavbar";
import Navbar from "../components/Navbar";
import Footer from "../components/Footer";
import TermsChangedNotice from "../components/TermsChangedNotice";
import RecruiterNotice from "../components/RecruiterNotice";
import WithdrawnOffer from "../components/WithdrawnOffer";
import apiService from '../services/api';
import { sameId } from '../utils/ids';
import { formatDay } from '../utils/dates';
import { verificationText } from '../utils/verification';
import { TERM_LABELS, changedTerms } from '../utils/terms';
import { useAuth } from "../hooks/useAuth";
import { useShowWorkerMenu } from "../hooks/useShowWorkerMenu";
import PageSpinner from "../components/PageSpinner";
import { useEmployee } from "../components/EmployeeContext";

// Applications that are over or under way live in the Job Tracker instead.
const HIDDEN_STATUSES = ['signed', 'deployed', 'declined', 'withdrawn', 'completed'];
const CHECK_AGAIN_AFTER_MS = 30 * 1000;

const isOffer = (application) => application.application_status === 'accepted';

const fetchApplications = async () => (await apiService.getAppliedJobs()).data || [];

const jobOf = (application) => ({
  ...application.job,
  is_saved: application.is_saved,
  application_status: application.application_status,
  application_id: application.id,
  offer_version: application.offer_version,
  terms_changed: application.terms_changed,
  withdrawal_reason: application.withdrawal_reason
});

// The jobs listed under a tab. `applications` is only needed for Applied and Offers.
const loadJobs = async (tab, applications) => {
  let jobs;
  if (tab === 'saved') {
    jobs = ((await apiService.getSavedJobs()).data || []).map((saved) => ({ ...jobOf(saved), is_saved: true }));
  } else if (tab === 'applied') {
    jobs = applications.map(jobOf);
  } else if (tab === 'offers') {
    jobs = applications.filter(isOffer).map(jobOf);
  } else {
    jobs = (await apiService.getActiveJobPostings()).data || [];
  }
  // A withdrawn offer stays under Applied, so the worker sees why and can apply again.
  return jobs.filter((job) => !HIDDEN_STATUSES.includes(job.application_status)
    || (tab === 'applied' && job.application_status === 'withdrawn'));
};

// What the open job should show after a check in the background. Never swap the terms under
// someone who is reading them: an open offer stays as it is, and so do a job's old terms. If
// they have changed, signing or applying shows the worker what is different.
const refreshOpenJob = (open, jobs) => {
  const fresh = jobs.find((job) => sameId(job.id, open.id));
  if (!fresh || (open.application_status === 'accepted' && open.application_id)) return open;
  if (fresh.terms_version === open.terms_version) return { ...open, ...fresh };
  const { status, is_saved, application_status, application_id, withdrawal_reason } = fresh;
  return { ...open, status, is_saved, application_status, application_id, withdrawal_reason };
};

const EmployeeJobsPageInner = () => {
  const { user, primaryWallet, login } = useAuth();
  const { employeeData, isLoading: profileLoading } = useEmployee();
  const navigate = useNavigate();
  const [jobs, setJobs] = useState([]);
  const [selectedJob, setSelectedJob] = useState(null);
  const [error, setError] = useState(null);
  const [searchParams] = useSearchParams();
  const [showJobModal, setShowJobModal] = useState(false);
  const [activeFilter, setActiveFilter] = useState('all'); // 'all', 'saved', 'applied', 'offers'
  const [processingJobId, setProcessingJobId] = useState(null); // Track which job is being processed
  const showWorkerMenu = useShowWorkerMenu();
  // The tab the jobs on screen belong to. Until it is the open tab, its list is still loading.
  const [loadedFilter, setLoadedFilter] = useState(null);
  const listLoading = loadedFilter !== activeFilter;
  const latestFetch = useRef(0);
  const lastCheck = useRef(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [jobTypeFilter, setJobTypeFilter] = useState('');
  const [offersCount, setOffersCount] = useState(0);
  const [signing, setSigning] = useState(false);
  const [showDeclineModal, setShowDeclineModal] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [feeDisclosureAck, setFeeDisclosureAck] = useState(false);
  const [changesConfirmed, setChangesConfirmed] = useState(false);

  // Demo mode detection
  const isDemoMode = import.meta.env.VITE_DEMO_MODE === 'true';
  const [showDemoInfo, setShowDemoInfo] = useState(isDemoMode);


  // A tick applies to one offer on one set of terms, so it is cleared when either changes.
  useEffect(() => {
    setFeeDisclosureAck(false);
    setChangesConfirmed(false);
  }, [selectedJob?.id, selectedJob?.offer_version]);

  // Wait until we know who is asking, so the jobs load once with their own flags and not
  // first as a visitor's.
  useEffect(() => {
    if (profileLoading) return;
    fetchJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchJobs runs on filter/employee change by design; its identity is stable and adding it wouldn't change behavior
  }, [profileLoading, employeeData?.id, activeFilter]);

  useEffect(() => {
    const fetchOffersCount = async () => {
      if (!employeeData?.id) {
        setOffersCount(0);
        return;
      }

      try {
        setOffersCount((await fetchApplications()).filter(isOffer).length);
      } catch (err) {
        console.error('Error fetching offers count:', err);
        setOffersCount(0);
      }
    };

    fetchOffersCount();
  }, [employeeData?.id]);

  // When the worker comes back to this page, look for new offers and other changes without
  // disturbing what they are reading. Anything they do meanwhile (`busy`, another tab) drops
  // the answer, as it may be out of date by then.
  const busy = signing || declining || processingJobId !== null;
  useEffect(() => {
    if (!employeeData?.id || listLoading || busy) return;
    let dropped = false;

    const check = async () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastCheck.current < CHECK_AGAIN_AFTER_MS) return;
      lastCheck.current = Date.now();
      try {
        const applications = await fetchApplications();
        const latest = await loadJobs(activeFilter, applications);
        if (dropped) return;
        setOffersCount(applications.filter(isOffer).length);
        setJobs(latest);
        setSelectedJob((open) => (open ? refreshOpenJob(open, latest) : latest[0] || null));
      } catch (err) {
        console.error('Error checking for new offers:', err); // the page stays as it was
      }
    };

    // Coming back from another tab, or from another window.
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      dropped = true;
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [employeeData?.id, activeFilter, listLoading, busy]);

  // Handle search query from URL
  const urlSearchQuery = searchParams.get('search');
  useEffect(() => {
    if (urlSearchQuery) setSearchQuery(urlSearchQuery);
  }, [urlSearchQuery]);

  // Handle post-auth pending actions
  useEffect(() => {
    const action = searchParams.get('action');
    const jobId = searchParams.get('jobId');

    if (action && jobId && employeeData && jobs.length > 0) {
      // jobId comes from the URL (string); job.id comes from the API (BIGINT string).
      const job = jobs.find(j => sameId(j.id, jobId));

      if (job) {
        if (action === 'save') {
          handleSaveJob(job);
        } else if (action === 'apply') {
          // Apply on the terms they saw before logging in, not whatever the job says now.
          const pending = JSON.parse(localStorage.getItem('pendingAction') || '{}');
          handleApplyToJob({ ...job, terms_version: pending.termsVersion ?? job.terms_version, terms: pending.terms ?? job.terms });
        }
      }

      // Clear localStorage and URL params
      localStorage.removeItem('pendingAction');
      navigate('/job-search', { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot pending-action handler; the apply/save handlers are intentionally omitted so it runs only on the listed deps
  }, [employeeData, jobs, searchParams, navigate]);

  const fetchJobs = async () => {
    // Only the latest request may fill the page, in case an earlier tab answers last.
    const fetchId = ++latestFetch.current;
    try {
      const applications = ['applied', 'offers'].includes(activeFilter) ? await fetchApplications() : null;
      const visibleJobs = await loadJobs(activeFilter, applications);
      if (fetchId !== latestFetch.current) return;
      if (applications) setOffersCount(applications.filter(isOffer).length);
      setError(null);
      setJobs(visibleJobs);
      // Stay on the job they are reading if it is still in the list.
      const search = (urlSearchQuery || '').toLowerCase();
      const firstMatch = search && visibleJobs.find((job) =>
        [job.title, job.company_name, job.location].some((text) => text?.toLowerCase().includes(search)));
      setSelectedJob((current) =>
        visibleJobs.find((job) => sameId(job.id, current?.id)) || firstMatch || visibleJobs[0] || null);
    } catch (err) {
      if (fetchId !== latestFetch.current) return;
      console.error('API Error:', err);
      setError('Failed to load jobs. Please try again later.');
      setJobs([]);
      setSelectedJob(null);
    } finally {
      if (fetchId === latestFetch.current) {
        setLoadedFilter(activeFilter);
      }
    }
  };

  const formatDate = (dateString) => {
    if (!dateString) return 'Not specified';
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  const handleJobClick = (job) => {
    setSelectedJob(job);
    // On mobile screens, show modal instead of side panel
    if (window.innerWidth < 1024) {
      setShowJobModal(true);
    }
  };

  const handleSaveJob = async (job) => {
    if (!user) {
      // Store pending action for after authentication
      localStorage.setItem('pendingAction', JSON.stringify({
        type: 'save',
        jobId: job.id,
        timestamp: Date.now()
      }));
      localStorage.setItem('pendingRole', 'employee');
      localStorage.setItem('loginIntent', 'signup');
      window.dispatchEvent(new Event('roleSelected'));
      login();
      return;
    }

    const employeeId = employeeData?.id;
    if (!employeeId) {
      if (profileLoading) return; // Profile fetch still in flight — silently wait
      alert('Unable to find your employee profile. Please complete your profile first.');
      return;
    }

    setProcessingJobId(job.id);
    try {
      if (job.is_saved) {
        // Unsave the job
        await apiService.unsaveJob(job.id);
        
        // If on saved filter, refetch to update the list
        if (activeFilter === 'saved') {
          await fetchJobs();
        } else {
          // Update local state
          setJobs(jobs.map(j => 
            j.id === job.id ? { ...j, is_saved: false } : j
          ));
          if (selectedJob?.id === job.id) {
            setSelectedJob({ ...selectedJob, is_saved: false });
          }
        }
      } else {
        // Save the job
        await apiService.saveJob(job.id);
        // Update local state
        setJobs(jobs.map(j => 
          j.id === job.id ? { ...j, is_saved: true } : j
        ));
        if (selectedJob?.id === job.id) {
          setSelectedJob({ ...selectedJob, is_saved: true });
        }
      }
    } catch (err) {
      console.error('Error saving job:', err);
      // apiService uses fetch and throws `new Error(body.message)`, so the server's message
      // is on err.message. This read err.response?.data?.message — the axios shape — which
      // is always undefined here, so every failure showed the generic fallback instead of
      // the reason. That is what made "Cannot save a job you have an active application
      // for" surface as "Failed to save job. Please try again." (#162)
      const errorMessage = err?.message || 'Failed to save job. Please try again.';
      alert(errorMessage);
    } finally {
      setProcessingJobId(null);
    }
  };

  const handleApplyToJob = async (job) => {
    if (!user) {
      // Store pending action for after authentication
      localStorage.setItem('pendingAction', JSON.stringify({
        type: 'apply',
        jobId: job.id,
        termsVersion: job.terms_version,
        terms: job.terms,
        timestamp: Date.now()
      }));
      localStorage.setItem('pendingRole', 'employee');
      localStorage.setItem('loginIntent', 'signup');
      window.dispatchEvent(new Event('roleSelected'));
      login();
      return;
    }

    const employeeId = employeeData?.id;
    if (!employeeId) {
      if (profileLoading) return; // Profile fetch still in flight — silently wait
      alert('Unable to find your employee profile. Please complete your profile first.');
      return;
    }

    // Check if already applied
    if (job.application_status === 'pending' || job.application_status === 'applied' || job.application_status === 'accepted' || job.application_status === 'rejected' || job.application_status === 'declined' || job.application_status === 'signed' || job.application_status === 'deployed') {
      alert('You have already applied to this job');
      return;
    }

    setProcessingJobId(job.id);
    try {
      await apiService.applyToJob(job.id, job.terms_version);
      
      // If on saved filter, refetch to remove the job from saved list
      if (activeFilter === 'saved') {
        await fetchJobs();
      }
      // If on applied or offers filter, refetch to update the list
      else if (activeFilter === 'applied' || activeFilter === 'offers') {
        await fetchJobs();
      } else {
        // Update local state - mark as applied and unsaved
        setJobs(jobs.map(j => 
          j.id === job.id ? { ...j, application_status: 'pending', is_saved: false } : j
        ));
        if (selectedJob?.id === job.id) {
          setSelectedJob({ ...selectedJob, application_status: 'pending', is_saved: false });
        }
      }
      
      alert('Application submitted successfully!');
    } catch (err) {
      console.error('Error applying to job:', err);
      if (err?.code === 'TERMS_CHANGED') {
        // Show the job as it is now and what changed, so the worker can decide again.
        const { data: current } = await apiService.getJobPostingById(job.id).catch(() => ({}));
        if (current) {
          const changes = changedTerms(job.terms, current.terms);
          const updated = { ...job, ...current, jobTitle: current.title, companyName: current.company_name, page_changes: changes };
          setJobs((prev) => prev.map((j) => (j.id === job.id ? updated : j)));
          setSelectedJob(updated);
          if (window.innerWidth < 1024) setShowJobModal(true);
          if (changes.length) {
            alert(`This job has changed since you opened the page.\n\nWhat changed: ${changes.map(({ field }) => TERM_LABELS[field] || field).join(', ')}\n\nThe details are shown above the Apply button. Apply again if you still want the job.`);
            return;
          }
        }
      }
      // apiService throws new Error(body.message), so the server's reason is on
      // err.message. Hardcoding the alert hid it — "You already have an active
      // application for this job" surfaced as a generic failure, which reads as a bug in
      // the app rather than an answer to what the worker asked.
      alert(err?.message || 'Failed to apply to job. Please try again.');
    } finally {
      setProcessingJobId(null);
    }
  };

  const handleSignContract = async () => {
    if (!selectedJob?.application_id) {
      alert('Unable to find the application record for this offer.');
      return;
    }

    if (!primaryWallet) {
      alert('Wallet not connected. Please wait for your wallet to load.');
      return;
    }

    if (selectedJob.has_recruiter && !feeDisclosureAck) {
      alert('Please confirm you understand you owe no recruiter fees before signing.');
      return;
    }

    if (selectedJob.terms_changed?.length && !changesConfirmed) {
      alert('Please review what changed since you applied, and confirm it before signing.');
      return;
    }

    setSigning(true);
    try {
      // The server builds the message from the job's current terms. If they are not the terms
      // on this page, show the new ones and let the worker decide again.
      const { data: current } = await apiService.getOffer(selectedJob.application_id);
      if (current.offer_version !== selectedJob.offer_version) {
        const updated = { ...selectedJob, ...current.job, offer_version: current.offer_version, terms_changed: current.terms_changed };
        setJobs(jobs.map(job => job.application_id === updated.application_id ? updated : job));
        setSelectedJob(updated);
        alert('The terms of this offer have changed since you opened this page. Please review them, then sign if you still agree.');
        return;
      }

      const provider = await primaryWallet.getEthereumProvider();
      const signature = await provider.request({
        method: "eth_signTypedData_v4",
        params: [primaryWallet.address, JSON.stringify(current.offer)],
      });

      await apiService.updateApplicationStatus(selectedJob.application_id, 'signed', {
        offer_signature: signature,
        offer_version: current.offer_version,
        changes_confirmed: changesConfirmed,
      });

      const remainingJobs = jobs.filter(job => job.application_id !== selectedJob.application_id);
      setJobs(remainingJobs);
      setSelectedJob(remainingJobs[0] || null);
      setOffersCount((prev) => Math.max(prev - 1, 0));
      alert('Offer signed! The employer can now deploy and fund the contract.');
    } catch (err) {
      console.error('Error signing contract:', err);
      if (err?.message?.includes('rejected') || err?.message?.includes('denied')) {
        // A wallet cancellation, not a server refusal — the raw message is unhelpful here.
        alert('Signature request was cancelled.');
      } else {
        alert(err?.message || 'Failed to sign the contract. Please try again.');
      }
    } finally {
      setSigning(false);
    }
  };

  const handleDeclineOffer = () => {
    if (!selectedJob?.application_id) {
      alert('Unable to find the application record for this offer.');
      return;
    }
    setShowDeclineModal(true);
  };

  const confirmDeclineOffer = async () => {
    setDeclining(true);
    try {
      await apiService.updateApplicationStatus(selectedJob.application_id, 'declined');

      if (activeFilter === 'offers') {
        // Remove from offers list
        const remainingJobs = jobs.filter(job => job.application_id !== selectedJob.application_id);
        setJobs(remainingJobs);
        setSelectedJob(remainingJobs[0] || null);
      } else {
        // Update status in-place on All/Applied tabs
        const updatedJobs = jobs.map(job =>
          job.application_id === selectedJob.application_id
            ? { ...job, application_status: 'declined' }
            : job
        );
        setJobs(updatedJobs);
        setSelectedJob({ ...selectedJob, application_status: 'declined' });
      }

      setOffersCount((prev) => Math.max(prev - 1, 0));
      setShowDeclineModal(false);
    } catch (err) {
      console.error('Error declining offer:', err);
      alert(err?.message || 'Failed to decline the offer. Please try again.');
    } finally {
      setDeclining(false);
    }
  };

  // Client-side filtering based on search and filter inputs
  const filteredJobs = jobs.filter(job => {
    // Search filter (searches title, company name, and location)
    const searchLower = searchQuery.toLowerCase();
    const matchesSearch = !searchQuery ||
      job.title?.toLowerCase().includes(searchLower) ||
      job.company_name?.toLowerCase().includes(searchLower) ||
      job.location?.toLowerCase().includes(searchLower) ||
      job.description?.toLowerCase().includes(searchLower);

    // Location filter
    const matchesLocation = !locationFilter ||
      job.location?.toLowerCase().includes(locationFilter.toLowerCase());

    // Job type filter
    const matchesJobType = !jobTypeFilter ||
      job.job_type === jobTypeFilter;

    return matchesSearch && matchesLocation && matchesJobType;
  });

  // Get unique locations and job types for filter dropdowns
  const uniqueLocations = [...new Set(jobs.map(job => job.location).filter(Boolean))];
  const uniqueJobTypes = [...new Set(jobs.map(job => job.job_type).filter(Boolean))];

  if (error) {
    return (
      <div className="min-h-screen bg-gray-50">
        {showWorkerMenu ? <EmployeeNavbar /> : <Navbar />}
        <div className={`flex items-center justify-center h-96 ${showWorkerMenu ? 'pt-32' : 'pt-8'}`}>
          <div className="text-center">
            <div className="text-red-500 text-6xl mb-4">⚠️</div>
            <p className="text-gray-600">{error}</p>
            <button
              onClick={() => {
                setLoadedFilter(null);
                setError(null);
                fetchJobs();
              }}
              className="mt-4 bg-[#EE964B] text-white px-6 py-2 rounded-lg hover:bg-[#d97b33] transition-all"
            >
              Try Again
            </button>
          </div>
        </div>
        <Footer />
      </div>
    );
  }

  return (
    <div className="h-screen bg-gray-50 flex flex-col overflow-hidden">
      {showWorkerMenu ? <EmployeeNavbar /> : <Navbar />}

      <div className={`flex-1 flex flex-col ${showWorkerMenu ? 'pt-32' : 'pt-20'} overflow-hidden`}>

        {/* Demo Mode Info Banner */}
        {isDemoMode && showDemoInfo && showWorkerMenu && (
          <div className="bg-blue-50 border-l-4 border-blue-500 p-4 mx-4 mt-4 relative flex-shrink-0">
            <button
              onClick={() => setShowDemoInfo(false)}
              className="absolute top-2 right-2 text-blue-700 hover:text-blue-900 text-xl font-bold"
            >
              ×
            </button>
            <div className="flex items-start">
              <div className="flex-shrink-0">
                <svg className="h-5 w-5 text-blue-500" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                </svg>
              </div>
              <div className="ml-3">
                <h3 className="text-sm font-medium text-blue-800">Demo Mode</h3>
                <div className="mt-2 text-sm text-blue-700">
                  <p>This is a demonstration environment using Base Sepolia testnet. To test the full workflow with different roles, use separate email addresses for employer, worker, and mediator accounts.</p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Two-column layout taking full page width */}
        <div className="grid grid-cols-12 flex-1 overflow-hidden">
          {/* Left Side - Job List (narrow) */}
          <div className="col-span-12 lg:col-span-4 bg-gray-100 p-3 sm:p-4 lg:p-6 overflow-y-auto">
            <h2 className="text-lg sm:text-xl font-semibold text-[#0D3B66] mb-3 sm:mb-4">Job Listings</h2>

            {/* Search and Filter Section */}
            <div className="mb-4 space-y-3">
              {/* Search Input */}
              <div className="relative">
                <input
                  type="text"
                  placeholder="Search jobs, companies, locations..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full px-4 py-2 pl-10 pr-4 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#EE964B] focus:border-transparent text-sm"
                />
                <svg
                  className="absolute left-3 top-1/2 transform -translate-y-1/2 h-5 w-5 text-gray-400"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                  />
                </svg>
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    ×
                  </button>
                )}
              </div>

              {/* Filter Dropdowns */}
              <div className="grid grid-cols-2 gap-2">
                {/* Location Filter */}
                <select
                  value={locationFilter}
                  onChange={(e) => setLocationFilter(e.target.value)}
                  className="px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#EE964B] focus:border-transparent text-sm bg-white"
                >
                  <option value="">All Locations</option>
                  {uniqueLocations.map(location => (
                    <option key={location} value={location}>{location}</option>
                  ))}
                </select>

                {/* Job Type Filter */}
                <select
                  value={jobTypeFilter}
                  onChange={(e) => setJobTypeFilter(e.target.value)}
                  className="px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#EE964B] focus:border-transparent text-sm bg-white"
                >
                  <option value="">All Types</option>
                  {uniqueJobTypes.map(type => (
                    <option key={type} value={type}>{type}</option>
                  ))}
                </select>
              </div>

              {/* Active filters indicator */}
              {(searchQuery || locationFilter || jobTypeFilter) && (
                <div className="flex items-center gap-2 text-xs text-gray-600">
                  <span>Filters active:</span>
                  {searchQuery && (
                    <span className="bg-[#EE964B]/20 text-[#0D3B66] px-2 py-1 rounded">
                      "{searchQuery}"
                    </span>
                  )}
                  {locationFilter && (
                    <span className="bg-[#EE964B]/20 text-[#0D3B66] px-2 py-1 rounded">
                      {locationFilter}
                    </span>
                  )}
                  {jobTypeFilter && (
                    <span className="bg-[#EE964B]/20 text-[#0D3B66] px-2 py-1 rounded">
                      {jobTypeFilter}
                    </span>
                  )}
                  <button
                    onClick={() => {
                      setSearchQuery('');
                      setLocationFilter('');
                      setJobTypeFilter('');
                    }}
                    className="ml-auto text-[#EE964B] hover:text-[#d97b33] font-medium"
                  >
                    Clear all
                  </button>
                </div>
              )}

              {/* Results count */}
              <div className="text-xs text-gray-500">
                {listLoading ? 'Loading...' : `Showing ${filteredJobs.length} of ${jobs.length} jobs`}
              </div>
            </div>

            {/* Filter Navigation */}
            <div className="flex gap-2 mb-4 bg-white p-1 rounded-lg shadow-sm">
              <button
                onClick={() => setActiveFilter('all')}
                className={`flex-1 py-2 px-3 rounded-md text-xs sm:text-sm font-medium transition-all ${
                  activeFilter === 'all'
                    ? 'bg-[#EE964B] text-white shadow-sm'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                All Jobs
              </button>
              {showWorkerMenu && (
                <>
                  <button
                    onClick={() => setActiveFilter('saved')}
                    className={`flex-1 py-2 px-3 rounded-md text-xs sm:text-sm font-medium transition-all ${
                      activeFilter === 'saved'
                        ? 'bg-[#EE964B] text-white shadow-sm'
                        : 'text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    Saved
                  </button>
                  <button
                    onClick={() => setActiveFilter('applied')}
                    className={`flex-1 py-2 px-3 rounded-md text-xs sm:text-sm font-medium transition-all ${
                      activeFilter === 'applied'
                        ? 'bg-[#EE964B] text-white shadow-sm'
                        : 'text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    Applied
                  </button>
                  <button
                    onClick={() => setActiveFilter('offers')}
                    className={`flex-1 py-2 px-3 rounded-md text-xs sm:text-sm font-medium transition-all ${
                      activeFilter === 'offers'
                        ? 'bg-[#EE964B] text-white shadow-sm'
                        : 'text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      Offers
                      {offersCount > 0 && (
                        <span className="bg-white text-[#EE964B] px-2 py-0.5 rounded-full text-[10px] font-semibold">
                          {offersCount}
                        </span>
                      )}
                    </span>
                  </button>
                </>
              )}
            </div>
            
            {listLoading ? (
              <PageSpinner className="py-8" />
            ) : filteredJobs.length === 0 ? (
              <div className="text-center py-8">
                <div className="text-gray-400 text-6xl mb-4">
                  {(searchQuery || locationFilter || jobTypeFilter) ? '🔍' : '📋'}
                </div>
                <p className="text-gray-600">
                  {(searchQuery || locationFilter || jobTypeFilter)
                    ? 'No jobs match your search criteria'
                    : activeFilter === 'all'
                    ? 'No jobs available at the moment'
                    : activeFilter === 'offers'
                    ? 'No offers yet'
                    : `No ${activeFilter} jobs`
                  }
                </p>
                {(searchQuery || locationFilter || jobTypeFilter) && (
                  <button
                    onClick={() => {
                      setSearchQuery('');
                      setLocationFilter('');
                      setJobTypeFilter('');
                    }}
                    className="mt-3 text-[#EE964B] hover:text-[#d97b33] font-medium text-sm"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3 sm:space-y-4">
                {filteredJobs.map((job) => (
                  <div
                    key={job.id}
                    onClick={() => handleJobClick(job)}
                    className={`p-3 sm:p-4 rounded-lg cursor-pointer transition-all hover:bg-white hover:shadow-md ${
                      selectedJob?.id === job.id
                        ? 'bg-white shadow-md border-l-4 border-[#EE964B]'
                        : 'bg-white/50 hover:bg-white'
                    }`}
                  >
                    <div className="flex justify-between items-start mb-2">
                      <h3 className="font-semibold text-[#0D3B66] text-base sm:text-lg">
                        {job.title}
                      </h3>
                      <div className="flex gap-2 items-center">
                        {job.application_status && (
                          <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                            job.application_status === 'accepted' ? 'bg-green-100 text-green-800' :
                            job.application_status === 'rejected' ? 'bg-red-100 text-red-800' :
                            job.application_status === 'declined' ? 'bg-amber-100 text-amber-800' :
                            job.application_status === 'withdrawn' ? 'bg-orange-100 text-orange-800' :
                            job.application_status === 'pending' ? 'bg-blue-100 text-blue-800' :
                            job.application_status === 'signed' ? 'bg-purple-100 text-purple-800' :
                            job.application_status === 'deployed' ? 'bg-emerald-100 text-emerald-800' :
                            'bg-gray-100 text-gray-800'
                          }`}>
                            {job.application_status === 'accepted'
                              ? (activeFilter === 'applied' ? 'Offer Made' : 'Accepted')
                              : job.application_status === 'rejected' ? 'Rejected'
                              : job.application_status === 'declined' ? 'Declined'
                              : job.application_status === 'withdrawn' ? 'Offer withdrawn'
                              : job.application_status === 'pending'
                              ? (activeFilter === 'applied' ? 'Under Review' : 'Applied')
                              : job.application_status === 'signed' ? 'Signed'
                              : job.application_status === 'deployed' ? 'Deployed'
                              : job.application_status}
                          </span>
                        )}
                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                          job.status === 'active' ? 'bg-green-100 text-green-800' :
                          job.status === 'draft' ? 'bg-gray-100 text-gray-800' :
                          'bg-yellow-100 text-yellow-800'
                        }`}>
                          {job.status}
                        </span>
                      </div>
                    </div>

                    <p className="text-gray-600 mb-2 text-sm sm:text-base">{job.company_name}</p>

                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 text-xs sm:text-sm text-gray-500">
                      <span>📍 {job.location}</span>
                      <span>💰 {job.currency} {job.salary}/{job.pay_frequency}</span>
                    </div>

                    <div className="mt-2 text-xs text-gray-400">
                      Posted: {formatDate(job.created_at)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right Side - Job Details (wide) - Hidden on mobile */}
          <div className="hidden lg:block col-span-12 lg:col-span-8 bg-white p-3 sm:p-4 lg:p-6 overflow-y-auto">
            
            {listLoading ? null : selectedJob ? (
              <div className="space-y-6">
                {/* Header */}
                <div className="border-b border-gray-200 pb-4 text-center">
                  <div className="flex flex-col sm:flex-row sm:justify-center sm:items-center mb-2 gap-2 sm:gap-4">
                    <h3 className="text-xl sm:text-2xl font-bold text-[#0D3B66]">
                      {selectedJob.jobTitle || selectedJob.title}
                    </h3>
                    <span className={`px-3 py-1 rounded-full text-sm font-medium ${
                      selectedJob.status === 'active' ? 'bg-green-100 text-green-800' :
                      selectedJob.status === 'draft' ? 'bg-gray-100 text-gray-800' :
                      'bg-yellow-100 text-yellow-800'
                    }`}>
                      {selectedJob.status}
                    </span>
                  </div>
                  <p className="text-lg sm:text-xl text-[#EE964B] font-semibold">
                    {selectedJob.companyName || selectedJob.company_name}
                  </p>
                </div>

                {/* Key Information */}
                <div className="flex flex-wrap gap-2 sm:gap-4 justify-center">
                  <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                    <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">📍 </span>
                    <span className="text-gray-600 text-xs sm:text-sm">{selectedJob.location}</span>
                  </div>

                  <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                    <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">💰 </span>
                    <span className="text-gray-600 text-xs sm:text-sm">{selectedJob.currency} {selectedJob.salary}/{selectedJob.pay_frequency}</span>
                  </div>

                  <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                    <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">📅 </span>
                    <span className="text-gray-600 text-xs sm:text-sm">{selectedJob.job_type || 'Not specified'}</span>
                  </div>

                  <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                    <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">🏢 </span>
                    <span className="text-gray-600 text-xs sm:text-sm">{selectedJob.location_type || 'Not specified'}</span>
                  </div>

                  {selectedJob.application_deadline && (
                    <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                      <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">⏰ Apply by: </span>
                      <span className="text-gray-600 text-xs sm:text-sm">{formatDay(selectedJob.application_deadline)}</span>
                    </div>
                  )}
                </div>

                {/* Description */}
                {selectedJob.description && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">📝 Job Summary</h4>
                    <p className="text-gray-600 leading-relaxed">{selectedJob.description}</p>
                  </div>
                )}

                {/* Responsibilities */}
                {selectedJob.responsibilities && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">🎯 Responsibilities</h4>
                    <p className="text-gray-600 leading-relaxed whitespace-pre-line">{selectedJob.responsibilities}</p>
                  </div>
                )}

                {/* Skills */}
                {selectedJob.skills && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">🛠️ Required Skills</h4>
                    <p className="text-gray-600 leading-relaxed">{selectedJob.skills}</p>
                  </div>
                )}

                {/* How work is verified: part of what the worker signs */}
                {selectedJob.selected_oracles && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">✅ How Your Work Is Verified</h4>
                    <p className="text-gray-600 leading-relaxed">{verificationText(selectedJob.selected_oracles)}</p>
                  </div>
                )}

                <RecruiterNotice job={selectedJob} />

                {/* Additional Information */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {selectedJob.additional_compensation && (
                    <div className="bg-gray-50 p-4 rounded-lg">
                      <h4 className="font-semibold text-[#0D3B66] mb-2">💎 Additional Compensation</h4>
                      <p className="text-gray-600">{selectedJob.additional_compensation}</p>
                    </div>
                  )}
                  
                  {selectedJob.employee_benefits && (
                    <div className="bg-gray-50 p-4 rounded-lg">
                      <h4 className="font-semibold text-[#0D3B66] mb-2">🏥 Employee Benefits</h4>
                      <p className="text-gray-600">{selectedJob.employee_benefits}</p>
                    </div>
                  )}
                </div>

                {/* Company Description */}
                {selectedJob.company_description && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">🏢 About the Company</h4>
                    <p className="text-gray-600 leading-relaxed">{selectedJob.company_description}</p>
                  </div>
                )}

                {(!selectedJob.application_status || selectedJob.application_status === 'withdrawn') && (
                  <TermsChangedNotice
                    title="This job has changed since you opened the page"
                    beforeLabel="Before"
                    changes={selectedJob.page_changes}
                  />
                )}

                {/* Action Buttons */}
                <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 pt-4 border-t border-gray-200">
                  {selectedJob.application_status === 'accepted' ? (
                    activeFilter === 'applied' ? (
                      // Applied tab: informational only — show Offer Made badge
                      <div className="w-full text-center py-3">
                        <span className="inline-block px-4 py-2 rounded-lg text-sm font-medium bg-green-100 text-green-800">
                          Offer Made
                        </span>
                      </div>
                    ) : !selectedJob.application_id ? (
                      // All Jobs tab: application_id not loaded here — direct to Offers tab
                      <div className="w-full text-center py-3">
                        <p className="text-sm text-gray-600 mb-2">You have an offer for this job.</p>
                        <button
                          onClick={() => setActiveFilter('offers')}
                          className="px-6 py-2 rounded-lg font-semibold text-sm bg-green-600 text-white hover:bg-green-700 transition-all"
                        >
                          Go to Offers tab to sign
                        </button>
                      </div>
                    ) : (
                      // Offers tab: action buttons
                      <div className="w-full space-y-3">
                        <TermsChangedNotice
                          title="This offer is different from the job you applied for"
                          beforeLabel="When you applied"
                          changes={selectedJob.terms_changed}
                          confirmed={changesConfirmed}
                          onConfirm={setChangesConfirmed}
                        />
                        {selectedJob.has_recruiter && (
                          <label className="flex items-start gap-2 text-sm text-gray-700 bg-blue-50 border border-blue-200 rounded-lg p-3 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={feeDisclosureAck}
                              onChange={(e) => setFeeDisclosureAck(e.target.checked)}
                              className="mt-0.5"
                            />
                            <span>
                              This job was sourced through a recruiter. Any recruiter fee is paid entirely by the employer —
                              <strong> I understand I owe no recruiter fees.</strong>
                            </span>
                          </label>
                        )}
                        <div className="flex gap-3 w-full">
                          <button
                            onClick={handleSignContract}
                            disabled={signing || (selectedJob.has_recruiter && !feeDisclosureAck) || (selectedJob.terms_changed?.length > 0 && !changesConfirmed)}
                            className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-green-600 text-white hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {signing ? 'Signing...' : 'Sign & Accept'}
                          </button>
                          <button
                            onClick={handleDeclineOffer}
                            className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base border-2 border-red-300 text-red-600 hover:bg-red-50"
                          >
                            Decline Offer
                          </button>
                        </div>
                      </div>
                    )
                  ) : selectedJob.application_status === 'signed' ? (
                    <div className="w-full text-center py-3">
                      <span className="inline-block px-4 py-2 rounded-lg text-sm font-medium bg-purple-100 text-purple-800">
                        Offer Signed ✓
                      </span>
                    </div>
                  ) : selectedJob.application_status === 'deployed' ? (
                    <div className="w-full text-center py-3">
                      <span className="inline-block px-4 py-2 rounded-lg text-sm font-medium bg-emerald-100 text-emerald-800">
                        Contract Deployed ✓
                      </span>
                    </div>
                  ) : selectedJob.application_status === 'declined' ? (
                    <div className="w-full text-center py-3">
                      <span className="inline-block px-4 py-2 rounded-lg text-sm font-medium bg-amber-100 text-amber-800">
                        Offer Declined
                      </span>
                    </div>
                  ) : selectedJob.application_status === 'withdrawn' ? (
                    <WithdrawnOffer
                      job={selectedJob}
                      processing={processingJobId === selectedJob.id}
                      onApply={() => handleApplyToJob(selectedJob)}
                    />
                  ) : selectedJob.application_status === 'pending' || selectedJob.application_status === 'rejected' ? (
                    <div className="w-full text-center py-3">
                      <span className={`inline-block px-4 py-2 rounded-lg text-sm font-medium ${
                        selectedJob.application_status === 'rejected'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-blue-100 text-blue-800'
                      }`}>
                        {selectedJob.application_status === 'rejected'
                          ? 'Application Rejected'
                          : activeFilter === 'applied' ? 'Under Review' : 'Application Submitted ✓'}
                      </span>
                    </div>
                  ) : selectedJob.is_saved ? (
                    <>
                      <button
                        onClick={() => handleApplyToJob(selectedJob)}
                        disabled={processingJobId === selectedJob.id}
                        className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-[#EE964B] text-white hover:bg-[#d97b33]"
                      >
                        {processingJobId === selectedJob.id ? 'Processing...' : 'Apply Now'}
                      </button>
                      {/* The saved state previously rendered Apply alone, so there was no
                          way to unsave a job once saved — handleSaveJob's unsave branch was
                          unreachable from any control (#162). */}
                      <button
                        onClick={() => handleSaveJob(selectedJob)}
                        disabled={processingJobId === selectedJob.id}
                        title="Remove from your saved jobs"
                        className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-gray-200 text-[#0D3B66] hover:bg-gray-300"
                      >
                        {processingJobId === selectedJob.id ? 'Processing...' : 'Unsave'}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => handleApplyToJob(selectedJob)}
                        disabled={processingJobId === selectedJob.id}
                        className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-[#EE964B] text-white hover:bg-[#d97b33]"
                      >
                        {processingJobId === selectedJob.id ? 'Processing...' : 'Apply Now'}
                      </button>
                      <button
                        onClick={() => handleSaveJob(selectedJob)}
                        disabled={processingJobId === selectedJob.id}
                        className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-gray-200 text-[#0D3B66] hover:bg-gray-300"
                      >
                        {processingJobId === selectedJob.id ? 'Processing...' : 'Save Job'}
                      </button>
                    </>
                  )}
                </div>

                {/* Posted Date */}
                <div className="text-sm text-gray-500 text-center">
                  Posted on {formatDate(selectedJob.created_at)}
                </div>
              </div>
            ) : (
              <div className="text-center py-8">
                <div className="text-gray-400 text-6xl mb-4">👆</div>
                <p className="text-gray-600">Select a job from the list to view details</p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Job Modal */}
      {showJobModal && selectedJob && (
        <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg max-w-4xl w-full max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 p-4 flex justify-between items-center">
              <h2 className="text-lg font-semibold text-[#0D3B66]">Job Details</h2>
              <button
                onClick={() => setShowJobModal(false)}
                className="text-gray-500 hover:text-gray-700 text-2xl font-bold"
              >
                ×
              </button>
            </div>
            
            <div className="p-4 sm:p-6">
              {/* Same job details content as desktop */}
              <div className="space-y-6">
                {/* Header */}
                <div className="border-b border-gray-200 pb-4 text-center">
                  <div className="flex flex-col sm:flex-row sm:justify-center sm:items-center mb-2 gap-2 sm:gap-4">
                    <h3 className="text-xl sm:text-2xl font-bold text-[#0D3B66]">
                      {selectedJob.jobTitle || selectedJob.title}
                    </h3>
                    <span className={`px-3 py-1 rounded-full text-sm font-medium ${
                      selectedJob.status === 'active' ? 'bg-green-100 text-green-800' :
                      selectedJob.status === 'draft' ? 'bg-gray-100 text-gray-800' :
                      'bg-yellow-100 text-yellow-800'
                    }`}>
                      {selectedJob.status}
                    </span>
                  </div>
                  {selectedJob.application_status && (selectedJob.application_status === 'accepted' || selectedJob.application_status === 'rejected' || selectedJob.application_status === 'signed' || selectedJob.application_status === 'deployed') && (
                    <div className="mb-2">
                      <span className={`px-4 py-2 rounded-full text-sm font-semibold ${
                        selectedJob.application_status === 'accepted' ? 'bg-green-100 text-green-800' :
                        selectedJob.application_status === 'rejected' ? 'bg-red-100 text-red-800' :
                        selectedJob.application_status === 'signed' ? 'bg-purple-100 text-purple-800' :
                        selectedJob.application_status === 'deployed' ? 'bg-emerald-100 text-emerald-800' :
                        'bg-gray-100 text-gray-800'
                      }`}>
                        {selectedJob.application_status === 'accepted' ? '✓ Accepted' :
                         selectedJob.application_status === 'rejected' ? '✗ Rejected' :
                         selectedJob.application_status === 'signed' ? '✓ Signed' :
                         selectedJob.application_status === 'deployed' ? '✓ Deployed' :
                         selectedJob.application_status}
                      </span>
                    </div>
                  )}
                  <p className="text-lg sm:text-xl text-[#EE964B] font-semibold">
                    {selectedJob.companyName || selectedJob.company_name}
                  </p>
                </div>

                {/* Key Information */}
                <div className="flex flex-wrap gap-2 sm:gap-4 justify-center">
                  <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                    <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">📍 </span>
                    <span className="text-gray-600 text-xs sm:text-sm">{selectedJob.location}</span>
                  </div>

                  <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                    <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">💰 </span>
                    <span className="text-gray-600 text-xs sm:text-sm">{selectedJob.currency} {selectedJob.salary}/{selectedJob.pay_frequency}</span>
                  </div>

                  <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                    <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">📅 </span>
                    <span className="text-gray-600 text-xs sm:text-sm">{selectedJob.job_type || 'Not specified'}</span>
                  </div>

                  <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                    <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">🏢 </span>
                    <span className="text-gray-600 text-xs sm:text-sm">{selectedJob.location_type || 'Not specified'}</span>
                  </div>

                  {selectedJob.application_deadline && (
                    <div className="bg-gray-50 px-3 sm:px-4 py-2 rounded-lg">
                      <span className="font-semibold text-[#0D3B66] text-xs sm:text-sm">⏰ Apply by: </span>
                      <span className="text-gray-600 text-xs sm:text-sm">{formatDay(selectedJob.application_deadline)}</span>
                    </div>
                  )}
                </div>

                {/* Description */}
                {selectedJob.description && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">📝 Job Summary</h4>
                    <p className="text-gray-600 leading-relaxed">{selectedJob.description}</p>
                  </div>
                )}

                {/* Responsibilities */}
                {selectedJob.responsibilities && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">🎯 Responsibilities</h4>
                    <p className="text-gray-600 leading-relaxed whitespace-pre-line">{selectedJob.responsibilities}</p>
                  </div>
                )}

                {/* Skills */}
                {selectedJob.skills && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">🛠️ Required Skills</h4>
                    <p className="text-gray-600 leading-relaxed">{selectedJob.skills}</p>
                  </div>
                )}

                {/* How work is verified: part of what the worker signs */}
                {selectedJob.selected_oracles && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">✅ How Your Work Is Verified</h4>
                    <p className="text-gray-600 leading-relaxed">{verificationText(selectedJob.selected_oracles)}</p>
                  </div>
                )}

                <RecruiterNotice job={selectedJob} />

                {/* Additional Information */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {selectedJob.additional_compensation && (
                    <div className="bg-gray-50 p-4 rounded-lg">
                      <h4 className="font-semibold text-[#0D3B66] mb-2">💎 Additional Compensation</h4>
                      <p className="text-gray-600">{selectedJob.additional_compensation}</p>
                    </div>
                  )}
                  
                  {selectedJob.employee_benefits && (
                    <div className="bg-gray-50 p-4 rounded-lg">
                      <h4 className="font-semibold text-[#0D3B66] mb-2">🏥 Employee Benefits</h4>
                      <p className="text-gray-600">{selectedJob.employee_benefits}</p>
                    </div>
                  )}
                </div>

                {/* Company Description */}
                {selectedJob.company_description && (
                  <div>
                    <h4 className="font-semibold text-[#0D3B66] mb-2">🏢 About the Company</h4>
                    <p className="text-gray-600 leading-relaxed">{selectedJob.company_description}</p>
                  </div>
                )}

                {(!selectedJob.application_status || selectedJob.application_status === 'withdrawn') && (
                  <TermsChangedNotice
                    title="This job has changed since you opened the page"
                    beforeLabel="Before"
                    changes={selectedJob.page_changes}
                  />
                )}

                {/* Action Buttons */}
                <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 pt-4 border-t border-gray-200">
                  {selectedJob.application_status === 'accepted' ? (
                    activeFilter === 'applied' ? (
                      <div className="w-full text-center py-3">
                        <span className="inline-block px-4 py-2 rounded-lg text-sm font-medium bg-green-100 text-green-800">
                          Offer Made
                        </span>
                      </div>
                    ) : !selectedJob.application_id ? (
                      // All Jobs tab: application_id not loaded here — direct to Offers tab
                      <div className="w-full text-center py-3">
                        <p className="text-sm text-gray-600 mb-2">You have an offer for this job.</p>
                        <button
                          onClick={() => setActiveFilter('offers')}
                          className="px-6 py-2 rounded-lg font-semibold text-sm bg-green-600 text-white hover:bg-green-700 transition-all"
                        >
                          Go to Offers tab to sign
                        </button>
                      </div>
                    ) : (
                      <div className="w-full space-y-3">
                        <TermsChangedNotice
                          title="This offer is different from the job you applied for"
                          beforeLabel="When you applied"
                          changes={selectedJob.terms_changed}
                          confirmed={changesConfirmed}
                          onConfirm={setChangesConfirmed}
                        />
                        {selectedJob.has_recruiter && (
                          <label className="flex items-start gap-2 text-sm text-gray-700 bg-blue-50 border border-blue-200 rounded-lg p-3 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={feeDisclosureAck}
                              onChange={(e) => setFeeDisclosureAck(e.target.checked)}
                              className="mt-0.5"
                            />
                            <span>
                              This job was sourced through a recruiter. Any recruiter fee is paid entirely by the employer —
                              <strong> I understand I owe no recruiter fees.</strong>
                            </span>
                          </label>
                        )}
                        <div className="flex gap-3 w-full">
                          <button
                            onClick={handleSignContract}
                            disabled={signing || (selectedJob.has_recruiter && !feeDisclosureAck) || (selectedJob.terms_changed?.length > 0 && !changesConfirmed)}
                            className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-green-600 text-white hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {signing ? 'Signing...' : 'Sign & Accept'}
                          </button>
                          <button
                            onClick={handleDeclineOffer}
                            className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base border-2 border-red-300 text-red-600 hover:bg-red-50"
                          >
                            Decline Offer
                          </button>
                        </div>
                      </div>
                    )
                  ) : selectedJob.application_status === 'signed' ? (
                    <div className="w-full text-center py-3">
                      <span className="inline-block px-4 py-2 rounded-lg text-sm font-medium bg-purple-100 text-purple-800">
                        Offer Signed ✓
                      </span>
                    </div>
                  ) : selectedJob.application_status === 'deployed' ? (
                    <div className="w-full text-center py-3">
                      <span className="inline-block px-4 py-2 rounded-lg text-sm font-medium bg-emerald-100 text-emerald-800">
                        Contract Deployed ✓
                      </span>
                    </div>
                  ) : selectedJob.application_status === 'declined' ? (
                    <div className="w-full text-center py-3">
                      <span className="inline-block px-4 py-2 rounded-lg text-sm font-medium bg-amber-100 text-amber-800">
                        Offer Declined
                      </span>
                    </div>
                  ) : selectedJob.application_status === 'withdrawn' ? (
                    <WithdrawnOffer
                      job={selectedJob}
                      processing={processingJobId === selectedJob.id}
                      onApply={() => handleApplyToJob(selectedJob)}
                    />
                  ) : selectedJob.application_status === 'pending' || selectedJob.application_status === 'rejected' ? (
                    <div className="w-full text-center py-3">
                      <span className={`inline-block px-4 py-2 rounded-lg text-sm font-medium ${
                        selectedJob.application_status === 'rejected'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-blue-100 text-blue-800'
                      }`}>
                        {selectedJob.application_status === 'rejected'
                          ? 'Application Rejected'
                          : activeFilter === 'applied' ? 'Under Review' : 'Application Submitted ✓'}
                      </span>
                    </div>
                  ) : selectedJob.is_saved ? (
                    <>
                      <button
                        onClick={() => handleApplyToJob(selectedJob)}
                        disabled={processingJobId === selectedJob.id}
                        className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-[#EE964B] text-white hover:bg-[#d97b33]"
                      >
                        {processingJobId === selectedJob.id ? 'Processing...' : 'Apply Now'}
                      </button>
                      {/* The saved state previously rendered Apply alone, so there was no
                          way to unsave a job once saved — handleSaveJob's unsave branch was
                          unreachable from any control (#162). */}
                      <button
                        onClick={() => handleSaveJob(selectedJob)}
                        disabled={processingJobId === selectedJob.id}
                        title="Remove from your saved jobs"
                        className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-gray-200 text-[#0D3B66] hover:bg-gray-300"
                      >
                        {processingJobId === selectedJob.id ? 'Processing...' : 'Unsave'}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => handleApplyToJob(selectedJob)}
                        disabled={processingJobId === selectedJob.id}
                        className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-[#EE964B] text-white hover:bg-[#d97b33]"
                      >
                        {processingJobId === selectedJob.id ? 'Processing...' : 'Apply Now'}
                      </button>
                      <button
                        onClick={() => handleSaveJob(selectedJob)}
                        disabled={processingJobId === selectedJob.id}
                        className="flex-1 py-3 px-4 sm:px-6 rounded-lg font-semibold transition-all text-sm sm:text-base bg-gray-200 text-[#0D3B66] hover:bg-gray-300"
                      >
                        {processingJobId === selectedJob.id ? 'Processing...' : 'Save Job'}
                      </button>
                    </>
                  )}
                </div>

                {/* Posted Date */}
                <div className="text-sm text-gray-500 text-center">
                  Posted on {formatDate(selectedJob.created_at)}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Decline Offer Confirmation Modal */}
      {showDeclineModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-lg max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-[#0D3B66]">Decline Offer</h3>
              <button
                onClick={() => setShowDeclineModal(false)}
                className="text-gray-400 hover:text-gray-600 text-xl leading-none"
              >
                &times;
              </button>
            </div>

            <div className="mb-4">
              <p className="text-sm text-gray-600 mb-3">
                Are you sure you want to decline the offer for <strong>{selectedJob?.title}</strong> with <strong>{selectedJob?.company_name}</strong>?
              </p>
              <p className="text-sm text-red-600 font-medium">
                This action cannot be undone. The offer will be moved to the employer's rejected archive.
              </p>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => setShowDeclineModal(false)}
                disabled={declining}
                className="flex-1 px-4 py-2 border border-gray-200 rounded-lg text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={confirmDeclineOffer}
                disabled={declining}
                className="flex-1 bg-red-600 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-red-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {declining ? 'Declining...' : 'Decline Offer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export { EmployeeJobsPageInner as default };
