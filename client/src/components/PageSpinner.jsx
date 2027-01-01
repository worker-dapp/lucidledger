import React from "react";

// Shown while we don't yet know who is logged in, or their profile is still loading.
const PageSpinner = ({ className = "min-h-[50vh]" }) => (
  <div className={`flex items-center justify-center ${className}`} role="status" aria-label="Loading">
    <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-[#0D3B66]" />
  </div>
);

export default PageSpinner;
