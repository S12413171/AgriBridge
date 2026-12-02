'use client'

import { useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription, Button, Badge } from '../ui'
import { ChevronDown, ChevronUp, Sparkles, Info, CheckCircle } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'

export function DemoGuide() {
  const { t } = useLanguage()
  const [expanded, setExpanded] = useState(false)

  const steps = [
    {
      step: 1,
      title: 'Sign in as a verified buyer',
      description: 'Use an authorized buyer account to access procurement tools.',
      path: '/login',
      icon: '🔐'
    },
    {
      step: 2,
      title: 'Review live supplier matches',
      description: 'Matching uses current product records, available stock and your selected requirements.',
      path: '/buyer/matching',
      icon: '✨'
    },
    {
      step: 3,
      title: 'Place an order',
      description: 'Confirm the selected live product quantities to create a database-backed order.',
      path: '/buyer/matching',
      icon: '📦'
    },
    {
      step: 4,
      title: 'Review saved order details',
      description: 'See actual order items, suppliers, quantities, status and recorded amounts.',
      path: '/buyer/orders',
      icon: '📋'
    },
    {
      step: 5,
      title: 'Check current inventory',
      description: 'Successful orders deduct the allocated quantities from product stock.',
      path: '/marketplace',
      icon: '📊'
    },
    {
      step: 6,
      title: 'Track order status',
      description: 'Authorized suppliers can update orders as they progress.',
      path: '/farmer/orders',
      icon: '👨‍🌾'
    },
    {
      step: 7,
      title: 'Review notifications',
      description: 'Order notifications reflect saved order and status events.',
      path: '/buyer/dashboard',
      icon: '🔔'
    },
    {
      step: 8,
      title: 'Review platform activity',
      description: 'Dashboard totals are calculated from available database records.',
      path: '/admin/dashboard',
      icon: '📈'
    }
  ]

  return (
    <Card className="border border-border bg-card-bg shadow-sm">
      <CardHeader>
        <div className="flex justify-between items-center">
          <div className="flex items-center space-x-2">
            <Sparkles className="w-5 h-5 text-primary dark:text-[#8FBF2E]" />
            <CardTitle className="text-xl text-foreground">{t('guide.title')}</CardTitle>
            <Badge variant="secondary">8 Steps</Badge>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setExpanded(!expanded)}
            className="text-neutral-600 dark:text-neutral-400 hover:text-foreground"
          >
            {expanded ? (
              <>
                <ChevronUp className="w-4 h-4 mr-1" />
                {t('guide.collapse')}
              </>
            ) : (
              <>
                <ChevronDown className="w-4 h-4 mr-1" />
                {t('guide.expand')}
              </>
            )}
          </Button>
        </div>
        <CardDescription className="text-neutral-500">
          {t('guide.subtitle')}
        </CardDescription>
      </CardHeader>
      {expanded && (
        <CardContent>
          <div className="space-y-4">
            <div className="p-4 bg-primary/5 dark:bg-primary-950/40 rounded-xl border border-primary/20 dark:border-primary-800">
              <div className="flex items-start space-x-3">
                <Info className="w-5 h-5 text-primary dark:text-[#8FBF2E] mt-0.5 shrink-0" />
                <div className="text-sm text-foreground">
                  <p className="font-semibold mb-1">Live Data</p>
                  <p className="text-neutral-600 dark:text-neutral-800">Order totals, supplier allocations and quantities come from saved order items. Savings are shown only when a value is stored.</p>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              {steps.map((step) => (
                <div key={step.step} className="flex items-start space-x-4 p-4 bg-card-bg dark:bg-card-bg/60 rounded-xl border border-border hover:border-primary/40 hover:shadow-md transition-all">
                  <div className="w-10 h-10 rounded-full bg-forest-900 text-white flex items-center justify-center shrink-0 font-bold text-lg shadow-md">
                    {step.step}
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center space-x-2 mb-1">
                      <span className="text-lg">{step.icon}</span>
                      <h4 className="font-semibold text-foreground">{step.title}</h4>
                    </div>
                    <p className="text-sm text-neutral-600 dark:text-neutral-400">{step.description}</p>
                  </div>
                </div>
              ))}
            </div>

            <div className="p-4 bg-success-light rounded-xl border border-success/30">
              <div className="flex items-start space-x-3">
                <CheckCircle className="w-5 h-5 text-success mt-0.5 shrink-0" />
                <div className="text-sm text-foreground">
                  <p className="font-semibold mb-1">Quick Reset</p>
                  <p className="text-neutral-600 dark:text-neutral-800">Reload the dashboard or return to it after placing an order to refresh saved order history.</p>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      )}
    </Card>
  )
}
