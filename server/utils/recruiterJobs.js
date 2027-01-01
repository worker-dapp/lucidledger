const { Op, literal } = require('sequelize');

// Which of a recruiter's assigned jobs they still see, on My Jobs and in Candidates.
//
// An employer can delete a job at any time. It then leaves the recruiter's lists, unless someone
// was hired through it or a fee was recorded: the recruiter may be owed money for it, or need the
// record of being paid, and the employer must not be able to hide that by deleting the job.
//
// Spread into a JobPosting `where`, next to the recruiter_id that limits it to the caller.
const visibleToRecruiter = () => ({
  id: {
    [Op.in]: literal(`(
      SELECT jp.id FROM job_postings jp
      WHERE jp.status IS DISTINCT FROM 'deleted'
         OR EXISTS (SELECT 1 FROM recruiter_fee_payments f WHERE f.job_posting_id = jp.id)
         OR EXISTS (SELECT 1 FROM deployed_contracts dc WHERE dc.job_posting_id = jp.id)
         OR EXISTS (SELECT 1 FROM job_applications a
                    WHERE a.job_posting_id = jp.id AND a.application_status = 'signed')
    )`)
  }
});

// The stored application_count column is never updated, so count the applications themselves.
const applicationCount = () => [
  literal('(SELECT COUNT(*)::int FROM job_applications a WHERE a.job_posting_id = "JobPosting"."id")'),
  'application_count'
];

module.exports = { visibleToRecruiter, applicationCount };
