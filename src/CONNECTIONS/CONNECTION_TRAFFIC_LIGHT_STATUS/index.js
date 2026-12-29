const Connection = require('../Connection')
const { deserialize, isEmailValid, isUrl, services } = require('@stickyto/openbox-node-utils')
const { encode } = require('html-entities')

const SYSTEMS = [
  {
    id: 'KAPPTURE',
    name: 'Kappture',
    color: '#e72077',
    sla: 1200,
    emails: [
      // 'swiftpos.possupport@oolio.com'
      'swiftpos@sticky.to'
    ]
  },
  {
    id: 'SWIFTPOS',
    name: 'Swiftpos',
    color: '#673ab6',
    sla: 1200,
    emails: [
      'helpdesk@kappture.co.uk'
    ]
  },
  {
    id: 'BRISK',
    name: 'Brisk',
    color: '#e72077',
    sla: 1200,
    emails: [
      'helpdesk@kappture.co.uk'
    ]
  },
  {
    id: 'LINNEY',
    name: 'Linney',
    color: '#333333',
    sla: 1200,
    emails: []
  },
  {
    id: 'BOXBAR',
    name: 'Boxbar',
    color: '#ff00bf',
    sla: 1200,
    emails: [
      'support@boxbar.live'
    ]
  },
  {
    id: 'STICKY',
    name: 'Sticky',
    color: '#211552',
    sla: 1200,
    emails: [
      'support@sticky.to'
    ]
  },
  {
    id: 'LEVY',
    name: 'Levy',
    color: '#000000',
    sla: 1200,
    emails: []
  },
  {
    id: 'LEAD',
    name: 'Lead',
    color: '#322cbe',
    emails: [
    ]
  },
  {
    id: 'COORS',
    name: 'Coors (MDU)',
    color: '#006AB3',
    sla: 1200,
    emails: [
    ]
  },
  {
    id: 'MU_IT',
    name: '44187 [MU] IT',
    color: '#C50317',
    sla: 1200,
    emails: [
    ]
  },
  {
    id: 'MU_NETWORK',
    name: '44187 [MU] Network',
    color: '#C50317',
    sla: 1200,
    emails: [
    ]
  }
]

const getEventLinkedIncidentId = event => {
  if (!event || !event.moreEventIds) return undefined
  return event.moreEventIds.toArray()[0]
}

const getCustomDataValue = (customData, key) => {
  if (!customData) return undefined
  return typeof customData.get === 'function' ? customData.get(key) : customData[key]
}

const sendIncidentEmail = async (rdic, { user, system, thing, event, customData, federatedUser, additionalEmails = [], subjectVerb = 'New' }) => {
  if (!system) return
  const emails = [...new Set([
    ...getCustomDataValue(user.customData, 'Traffic Light Status incident emails') || [],
    ...additionalEmails,
    federatedUser && federatedUser.email
  ].filter(_ => _))]
  const priority = String(getCustomDataValue(customData, 'Priority') || 'P0').slice(0, 2)
  const description = String(getCustomDataValue(customData, 'Description') || 'No description supplied.')
  const photoUrl = deserialize(getCustomDataValue(customData, 'Photo'), user, true)
  const photoLink = typeof photoUrl === 'string' && isUrl(photoUrl)
    ? `<p><a href="${encode(photoUrl)}"><strong>View photo</strong></a></p>`
    : ''
  const incidentId = getEventLinkedIncidentId(event) || event.id
  const subject = `[${priority}] ${subjectVerb} Traffic Light Status incident · ${system.name}`
  const asset = thing ? `${encode(thing.name || 'Unknown asset')} (${encode(thing.theirId || '?')})` : 'Unknown asset'
  const message = `
<p><strong>INC-${incidentId.substring(0, 8).toUpperCase()}</strong></p>
<p><strong>System:</strong> ${encode(system.name)}</p>
<p><strong>Asset:</strong> ${asset}</p>
<p><strong>Priority:</strong> ${encode(priority)}</p>
<p><strong>Description:</strong> ${encode(description)}</p>
${photoLink}
`
  await Promise.all(emails.map(to => services.mail.quickSend(rdic, { user, subject, message, to })))
}

module.exports = new Connection({
  id: 'CONNECTION_TRAFFIC_LIGHT_STATUS',
  name: 'Traffic Light Status',
  type: 'CONNECTION_TYPE_ERP',
  partnerNames: ['Traffic Light Status', 'Compass Group'],
  color: '#1e272e',
  logo: cdn => `${cdn}/connections/CONNECTION_TRAFFIC_LIGHT_STATUS.svg`,
  configNames: ['Systems (comma separated id keys)'],
  configDefaults: [''],
  instructions: () => [
    {
      "id": "71d05208-3781-4c24-996e-c4c0d1c6b228",
      "config": {
        "what": JSON.stringify(SYSTEMS.map(_ => ({ id: _.id, name: _.name, color: _.color, sla: _.sla, slaAcknowledgement: typeof _.slaAcknowledgement === 'number' ? _.slaAcknowledgement : _.sla, slaResolve: typeof _.slaResolve === 'number' ? _.slaResolve : _.sla })), null, 2),
        "font": "#1e272e--left--80%--false",
        "backgroundColour": "#FFFFFF"
      }
    }
  ],
  eventHooks: {
    'LD_V2': async function (config, connectionContainer) {
      const { rdic, event, user, application, thing, customData, createEvent } = connectionContainer
      const ignoreThing = !thing || !thing.customData.get('Traffic Light Status system')
      if (ignoreThing) {
        return
      }
      const systemId = thing.customData.get('Traffic Light Status system')
      const system = SYSTEMS.find(_ => _.id === systemId)
      const whichFu = await rdic.dlGetFederatedUser({ userId: user.id, federatedUserId: event.federatedUserId })
      console.warn('[DebugLaterTls] event', event)
      console.warn('[DebugLaterTls] whichFu', whichFu)
      console.warn('[DebugLaterTls] customData', customData)
      const incident = await createEvent({
        type: 'TRAFFIC_LIGHT_STATUS_INCIDENT',
        userId: user.id,
        applicationId: application ? application.id : undefined,
        thingId: thing ? thing.id : undefined,
        federatedUserId: whichFu ? whichFu.id : undefined,
        linearData: [systemId],
        customData: {
          'Priority': (customData['This is a...'] || 'P0').slice(0, 2),
          'Photo': customData['What can you see?'],
          'Description': customData['Anything else we should know?']
        }
      })
      await sendIncidentEmail(rdic, {
        user,
        system,
        thing,
        event: incident,
        customData: incident.customData,
        federatedUser: whichFu
      })
    },
    'TRAFFIC_LIGHT_STATUS_INCIDENT_ESCALATE': async function (config, connectionContainer) {
      const { rdic, event, user, thing, customData } = connectionContainer
      const target = getCustomDataValue(customData, 'Escalation target') || 'Supplier'
      if (!['Supplier', 'Client'].includes(target)) throw new Error('Invalid incident escalation target.')
      let additionalEmails
      if (target === 'Client') {
        const configuredEmail = getCustomDataValue(user.customData, 'Traffic Light Status client escalation email')
        const clientEmail = typeof configuredEmail === 'string' ? configuredEmail.trim() : ''
        if (!isEmailValid(clientEmail)) throw new Error('Set a valid Client escalation email in Traffic Light Status settings before escalating to the client.')
        additionalEmails = [clientEmail]
      }
      const systemId = thing && thing.customData.get('Traffic Light Status system')
      const system = SYSTEMS.find(_ => _.id === systemId)
      if (!additionalEmails) additionalEmails = system && Array.isArray(system.emails) ? system.emails : []
      const whichFu = event.federatedUserId
        ? await rdic.dlGetFederatedUser({ userId: user.id, federatedUserId: event.federatedUserId })
        : undefined
      await sendIncidentEmail(rdic, {
        user,
        system,
        thing,
        event,
        customData,
        federatedUser: whichFu,
        additionalEmails,
        subjectVerb: `Escalated to ${target.toLowerCase()}`
      })
    }
  }
})
