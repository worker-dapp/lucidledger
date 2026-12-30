// Tells a worker, in the job listing, that a recruiter is involved. Who the recruiter is and
// what they are paid stays private.
const RecruiterNotice = ({ job }) =>
  job.has_recruiter ? (
    <div>
      <h4 className="font-semibold text-[#0D3B66] mb-2">🤝 Recruiter</h4>
      <p className="text-gray-600 leading-relaxed">
        The employer is using a recruiter for this job. Any recruiter fee is paid entirely by the
        employer. <strong>You should never be asked to pay one.</strong>
      </p>
    </div>
  ) : null;

export default RecruiterNotice;
