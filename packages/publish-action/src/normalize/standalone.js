/**
 * Standalone builds (a site that has left Galascribe): the template switches
 * off every reader feature that needs Galascribe, and this module tells the
 * person which of those their repository still has turned on. Each feature
 * that is on in the normalized build input and off in the standalone site
 * becomes one non-blocking finding; a feature the repository already has off
 * is never mentioned.
 *
 * @module
 */

/**
 * @param {string} code the finding code
 * @param {string} feature the stable feature name
 * @param {string} sentence what was switched off, in plain words
 * @param {string} recovery what the person can do about it
 * @param {'WARNING' | 'ADVISORY'} [severity] how loudly to say it
 * @returns {import('../types.js').PublishActionFinding} the finding
 */
function featureOff(code, feature, sentence, recovery, severity = 'WARNING') {
  return {
    code,
    severity,
    detail: sentence,
    evidence: { feature },
    recovery,
    overridable: false,
  };
}

/**
 * @param {unknown} value a possible object
 * @returns {Record<string, any>} the object, or an empty one
 */
function objectOf(value) {
  return value !== null && typeof value === 'object'
    ? /** @type {Record<string, any>} */ (value)
    : {};
}

/**
 * The findings for the Galascribe-dependent features a standalone build
 * switched off.
 *
 * @param {Record<string, any>} buildInput the normalized build input
 * @returns {import('../types.js').PublishActionFinding[]} one finding per
 *   feature that is on in the repository and off in the standalone site
 */
export function standaloneFindings(buildInput) {
  /** @type {import('../types.js').PublishActionFinding[]} */
  const findings = [];
  const interactions = objectOf(
    objectOf(objectOf(buildInput.modules).interactions).config,
  );
  const publication = objectOf(buildInput.publication);
  const attribution = objectOf(objectOf(buildInput.appearance).attribution);

  if (objectOf(interactions.reactions).enabled === true) {
    findings.push(
      featureOff(
        'STANDALONE_REACTIONS_OFF',
        'reactions',
        'Reactions are turned off: they need Galascribe, and this site now builds without it.',
        'Nothing to do. Set "reactions.enabled" to false in the interactions module to stop seeing this note.',
      ),
    );
  }
  if (objectOf(interactions.comments).enabled === true) {
    findings.push(
      featureOff(
        'STANDALONE_COMMENTS_OFF',
        'comments',
        'Comments are turned off: they need Galascribe, and this site now builds without it.',
        'Nothing to do. Set "comments.enabled" to false in the interactions module to stop seeing this note.',
      ),
    );
  }
  const counts = objectOf(interactions.publicCounts);
  if (counts.reactions === true || counts.comments === true) {
    findings.push(
      featureOff(
        'STANDALONE_PUBLIC_COUNTS_OFF',
        'publicCounts',
        'Public reaction and comment counts are turned off: they need Galascribe, and this site now builds without it.',
        'Nothing to do. Set both "publicCounts" members to false in the interactions module to stop seeing this note.',
      ),
    );
  }
  if (objectOf(interactions.follows).enabled === true) {
    findings.push(
      featureOff(
        'STANDALONE_FOLLOWS_OFF',
        'follows',
        'Following an author is turned off: it needs Galascribe, and this site now builds without it.',
        'Nothing to do. Set "follows.enabled" to false in the interactions module to stop seeing this note.',
      ),
    );
  }
  if (objectOf(publication.newsletter).mode === 'galascribe') {
    findings.push(
      featureOff(
        'STANDALONE_NEWSLETTER_OFF',
        'newsletter',
        'The newsletter signup is turned off: it needs Galascribe, and this site now builds without it.',
        'Point "newsletter" in publication.json at a signup page of your own to bring a signup back.',
      ),
    );
  }
  if (objectOf(publication.contactForm).enabled === true) {
    findings.push(
      featureOff(
        'STANDALONE_CONTACT_FORM_OFF',
        'contactForm',
        'The contact form is turned off: it needs Galascribe, and this site now builds without it.',
        'Nothing to do. Set "contactForm.enabled" to false in publication.json to stop seeing this note.',
      ),
    );
  }
  if (attribution.showMadeWith !== false) {
    findings.push(
      featureOff(
        'STANDALONE_MADE_WITH_LINK',
        'madeWithGalascribe',
        'The "Made with Galascribe" link in the footer is still on; this site no longer needs Galascribe to build.',
        'Set "showMadeWith" to false under "attribution" in appearance.json to remove the link.',
        'ADVISORY',
      ),
    );
  }
  return findings;
}
